import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '—';
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function openExternal(url) {
  if (!url) return;
  api('/open-external-url', 'POST', { url }).catch(() => {
    window.open(url, '_blank', 'noopener,noreferrer');
  });
}

export default function UpdateSettings({ auth } = {}) {
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [reconnecting, setReconnecting] = useState(false);
  const pollRef = useRef(null);
  const reconnectRef = useRef(null);

  const loadStatus = () =>
    api('/update/status', 'GET', undefined, { timeoutMs: 8000 })
      .then((v) => {
        setStatus(v);
        return v;
      })
      .catch((e) => setErr(e.message));

  useEffect(() => {
    loadStatus();
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
      if (reconnectRef.current) clearInterval(reconnectRef.current);
    };
  }, []);

  const stopPolling = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  const startReconnectWatch = (expectedVersion) => {
    setReconnecting(true);
    setNotice(`服务端已切换至 v${expectedVersion}，正在等待新版本重启上线…`);
    if (reconnectRef.current) clearInterval(reconnectRef.current);
    const startedAt = Date.now();
    reconnectRef.current = setInterval(async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          if (data?.ok && (!expectedVersion || data.version === expectedVersion || Date.now() - startedAt > 4000)) {
            clearInterval(reconnectRef.current);
            reconnectRef.current = null;
            setReconnecting(false);
            setNotice(`已更新至 v${data.version || expectedVersion}，即将刷新页面…`);
            setTimeout(() => window.location.reload(), 900);
          }
        }
      } catch {
        // Server is restarting; keep polling
      }
      if (Date.now() - startedAt > 60000) {
        clearInterval(reconnectRef.current);
        reconnectRef.current = null;
        setReconnecting(false);
        setErr('等待服务端重启超时，请手动刷新页面或检查服务端状态。');
      }
    }, 1200);
  };

  const startProgressPoll = (expectedVersion) => {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const v = await api('/update/status', 'GET', undefined, { timeoutMs: 5000 });
        setStatus(v);
        if (v.state === 'restarting') {
          stopPolling();
          setApplying(false);
          startReconnectWatch(expectedVersion || v.targetVersion);
        } else if (v.state === 'done') {
          stopPolling();
          setApplying(false);
          setNotice(v.message || '更新操作已完成。');
        } else if (v.state === 'error') {
          stopPolling();
          setApplying(false);
          setErr(v.error || '更新失败');
        }
      } catch {
        // On Linux self-restart, connection drops once new process restarts
        stopPolling();
        setApplying(false);
        startReconnectWatch(expectedVersion);
      }
    }, 650);
  };

  const handleCheck = async () => {
    setChecking(true);
    setErr('');
    setNotice('');
    setConfirmApply(false);
    try {
      const res = await api('/update/check', 'POST', {}, { timeoutMs: 30000 });
      await loadStatus();
      if (res?.result && !res.result.hasUpdate) {
        setNotice(`当前已是最新版本（v${res.result.currentVersion}）`);
      }
    } catch (e) {
      setErr(e.message || '检查更新失败');
    } finally {
      setChecking(false);
    }
  };

  const handleApply = async () => {
    const latest = status?.lastCheck;
    if (!latest?.hasUpdate) return;

    const strategy = status?.strategy;
    if (strategy === 'open_download' || strategy === 'download_url') {
      const targetUrl = latest.downloadUrl || latest.releaseUrl;
      if (auth?.isRemoteSession) {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      } else {
        openExternal(targetUrl);
      }
      setNotice('已开始下载新版安装包，下载完成后直接安装即可覆盖升级（保留全部配置）。');
      return;
    }

    setApplying(true);
    setConfirmApply(false);
    setErr('');
    setNotice('');
    try {
      const res = await api('/update/apply', 'POST', {}, { timeoutMs: 20000 });
      if (res?.alreadyLatest) {
        setApplying(false);
        setNotice(res.message || '当前已是最新版本');
        return;
      }
      if (res?.downloadUrl && (res.strategy === 'download_url' || res.strategy === 'open_download')) {
        setApplying(false);
        openExternal(res.downloadUrl);
        setNotice('已打开新版安装包下载链接。');
        return;
      }
      startProgressPoll(latest.latestVersion);
    } catch (e) {
      setApplying(false);
      setErr(e.message || '启动更新失败');
    }
  };

  const latest = status?.lastCheck || null;
  const activeBusy =
    applying ||
    reconnecting ||
    ['downloading', 'verifying', 'installing', 'restarting'].includes(status?.state);

  const pct =
    status?.totalBytes > 0
      ? Math.min(100, Math.round((status.downloadedBytes / status.totalBytes) * 100))
      : 0;

  const strategy = status?.strategy || 'download_url';
  const primaryLabel =
    strategy === 'self_replace'
      ? `立即在线更新并重启（v${latest?.latestVersion || ''}）`
      : strategy === 'download_and_run'
      ? `下载并启动覆盖安装（v${latest?.latestVersion || ''}）`
      : `下载新版安装包（v${latest?.latestVersion || ''}）`;

  return (
    <div id="sec-update" className="sp-sec-anchor">
      <div className="sec-title">软件更新</div>
      <div className="card sp-update-card">
        <div className="sp-update-head">
          <div className="sp-update-meta">
            <span className="sp-update-ver">v{status?.currentVersion || '—'}</span>
            {status?.platformLabel && (
              <span className="sp-update-plat">{status.platformLabel}</span>
            )}
            {latest && (
              <span className={'sp-badge ' + (latest.hasUpdate ? 'warn' : 'ok')}>
                {latest.hasUpdate ? `有新版本 v${latest.latestVersion}` : '已是最新'}
              </span>
            )}
          </div>
          <div className="sp-update-head-ops">
            <button
              type="button"
              className="btn btn-sm primary"
              disabled={checking || activeBusy}
              onClick={handleCheck}
            >
              {checking ? '正在检查…' : '检查更新'}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => openExternal(latest?.releaseUrl || status?.releasesUrl)}
            >
              发布页
            </button>
          </div>
        </div>

        <div className="sp-update-desc">
          自动查询 GitHub Releases 最新正式版并核对 <code>SHA256SUMS.txt</code> 校验和；
          {strategy === 'self_replace'
            ? 'Linux 服务端支持一键校验下载、原子替换并平滑重启，保留全部配置与数据。'
            : strategy === 'download_and_run'
            ? 'Windows 支持校验后直接拉起免卸载覆盖安装，保留配置与运行中的 MCP 副本。'
            : '下载后直接覆盖安装即可，沿用原签名与全部配置数据。'}
        </div>

        {err && (
          <div className="form-err" role="alert" style={{ marginTop: 10 }}>
            ⚠️ {err}
          </div>
        )}
        {notice && (
          <div className="sp-update-notice" role="status">
            ✓ {notice}
          </div>
        )}

        {activeBusy && (
          <div className="sp-update-progress" role="status">
            <div className="sp-update-progress-row">
              <span>{status?.message || '正在处理更新…'}</span>
              {status?.state === 'downloading' && status?.totalBytes > 0 && (
                <span className="sp-update-pct">
                  {pct}% · {formatBytes(status.downloadedBytes)} / {formatBytes(status.totalBytes)}
                </span>
              )}
            </div>
            <div className="sp-update-track">
              <div
                className={'sp-update-fill' + (status?.state !== 'downloading' ? ' indeterminate' : '')}
                style={{ width: status?.state === 'downloading' ? `${pct}%` : '100%' }}
              />
            </div>
          </div>
        )}

        {latest?.hasUpdate && (
          <div className="sp-update-box">
            <div className="sp-update-box-head">
              <div className="sp-update-box-title">
                <strong>v{latest.latestVersion}</strong>
                {latest.title && latest.title !== latest.tagName && (
                  <span className="sp-update-subtitle">{latest.title}</span>
                )}
              </div>
              <div className="sp-update-box-sub">
                {latest.publishedAt && <span>{formatDate(latest.publishedAt)}</span>}
                {latest.assetName && (
                  <span>
                    {latest.assetName}（{formatBytes(latest.assetSize)}）
                  </span>
                )}
              </div>
            </div>

            {latest.sha256 && (
              <div className="sp-update-sha">
                <span>SHA256</span>
                <code>{latest.sha256}</code>
              </div>
            )}

            {latest.notes && <pre className="sp-update-notes">{latest.notes}</pre>}

            <div className="sp-update-actions">
              {strategy === 'self_replace' && !confirmApply ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={activeBusy}
                  onClick={() => setConfirmApply(true)}
                >
                  {primaryLabel}
                </button>
              ) : strategy === 'self_replace' && confirmApply ? (
                <div className="sp-update-confirm">
                  <span>更新完成后服务会自动重启（约数秒），确认继续？</span>
                  <div className="sp-row-btns">
                    <button
                      type="button"
                      className="btn btn-sm primary"
                      disabled={activeBusy}
                      onClick={handleApply}
                    >
                      确认更新
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setConfirmApply(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  disabled={activeBusy}
                  onClick={handleApply}
                >
                  {primaryLabel}
                </button>
              )}

              {latest.downloadUrl && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => openExternal(latest.downloadUrl)}
                >
                  手动下载文件
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
