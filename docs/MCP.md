# MCP 与远程 Web 服务接入指南

[项目首页](../README.md) · [完整工具说明](../AI-MCP改进说明.md)

ShellPilot 在 **Windows、Android、Linux（含无桌面 VPS）** 三端共用同一套 Rust 后端，单端口统一提供：
- **远程 Web 控制台**（正常根路径，强制管理员账号密码，可选开启 TOTP 2FA）
- **外部 Agent MCP 接口**（STDIO、Streamable HTTP 与兼容版 HTTP + SSE）

---

## 一、MCP 三重安全防线

1. **随机长路径前缀（废除固定 `/mcp` 路径）**
   - 无论本机 `http://127.0.0.1:<端口>` 还是远程域名 `https://<自定义域名>`，HTTP 与 SSE 入口均强制携带高熵 36 位随机长路径前缀：
     - Streamable HTTP：`.../<随机长字符>/mcp`
     - Legacy SSE：`.../<随机长字符>/mcp/sse`（消息端点自动返回 `/<随机长字符>/mcp/messages?sessionId=...`）
   - 裸路径 `/mcp` 或猜错前缀的请求均直接返回普通 `404`。
2. **严格手动域名白名单（绝不自动扫描域名）**
   - 系统不会从浏览器 URL 或请求头自动扫描、推断或拼接远程域名。
   - 只有在设置页或命令行中**手动添加的完整域名**（如 `https://sp.example.com`），才会出现在 MCP 配置生成目标里并被后端放行；未添加远程域名时仅允许本机 `127.0.0.1` 连接。
3. **Bearer 连接密钥**
   - 每次 HTTP / SSE 请求必须携带 `Authorization: Bearer <64位连接密钥>`。
   - 随机长路径前缀与连接密钥均保存在本地独立认证文件 `mcp-http-auth.json` 中，重启不丢失，支持随时单独或同时轮换（轮换后旧连接立刻失效）。

---

## 二、远程 Web 服务（强制账密 + 可选 2FA）

- **单端口复用**：默认端口 `3737`（可自定义），支持切换监听 `127.0.0.1`（配合 Nginx / Caddy 域名反向代理）或 `0.0.0.0`（局域网 / 服务器直连）。
- **强制前置凭据**：未设置管理员账号与至少 8 位密码前，禁止开启远程 Web 服务。
- **不按 `127.0.0.1` 免登**：开启远程 Web 后，任何浏览器或反向代理进入的请求均强制走账密（+ 可选 2FA）登录；Windows / Android 本机应用窗口使用内存专属内部通行证免密使用。
- **两步验证（2FA）**：标准 RFC 6238 TOTP（兼容 Google Authenticator / 1Password / Bitwarden），开启时提供二维码扫描并生成 8 个一次性恢复码。
- **安卓后台保活**：在 Android 上开启远程 Web 服务或 MCP 时，系统自动维持通知栏前台服务避免后台断连。

---

## 三、无桌面 Linux VPS 一键安装与交互式控制台（TUI）

### 方式 A：一行命令安装 + 中文交互菜单（最简单，推荐）

```bash
curl -fsSL https://raw.githubusercontent.com/HANLINGVABCN/shellpilot-public/main/install.sh | bash
```

安装脚本会自动识别 `x86_64 / arm64`、校验 SHA256、配置 systemd 开机自启（无 systemd 容器自动使用内置后台守护），并直接进入中文交互控制台。以后随时只需输入：

```bash
shellpilot
```

即可通过数字编号完成全部操作：
- **`[1]` 一键引导配置**：5 步问答自动完成管理员账密、监听端口、可选 2FA 扫码、MCP 域名白名单与后台启动；
- **`[2]` 服务管理**：启动 / 停止 / 重启 / 查看运行日志 / 开机自启；
- **`[3]` / `[4]` 远程 Web 与 2FA**：开关服务、改账密、切反代/直连模式、扫码开 2FA；
- **`[5]` / `[6]` MCP 安全与配置**：手动管理域名白名单、轮换随机路径或 Token（自动热生效）、直接打印可复制的 JSON / TOML 配置；
- **`[7]` 服务器与配置备份**：在终端直接查看 / 添加 / 删除 SSH 服务器、设置 MCP 主机授权范围，并支持 `.spex`（加密）与 `.json` 备份导入导出（与 Windows / 安卓完全互通）；
- **`[8]` 反代模板**：一键生成带 WebSocket 和 SSE 透传的 Nginx / Caddy 配置。

### 方式 B：进阶非交互脚本命令（适合自动化编排）

```bash
shellpilot web set-auth --username admin
shellpilot web enable --bind 127.0.0.1 --port 3737
shellpilot web 2fa setup && shellpilot web 2fa confirm --code 123456
shellpilot mcp enable --mode auto
shellpilot mcp domain add https://sp.example.com
shellpilot mcp config --transport http --domain https://sp.example.com
shellpilot start
```

快捷服务命令：`shellpilot status` / `start` / `stop` / `restart` / `logs` / `setup`。

---

## 四、反向代理参考（Nginx 示例）

单端口同时反代远程 Web 控制台（含 WebSocket 终端）与远程 MCP（含 SSE 流式推送）：

```nginx
location / {
    proxy_pass http://127.0.0.1:3737;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;
    proxy_read_timeout 650s;
}
```

> 关键点：`proxy_set_header Host $host;` 用于向后端透传你在白名单里手动添加的域名；`proxy_buffering off;` 用于保证 SSE MCP 与流式响应实时到达。

---

## 五、工具与权限模式

| 工具 | 推荐用法 | 应用限制 |
| --- | --- | --- |
| `vps_list` | 获取授权主机 ID | 不返回密码、私钥等字段 |
| `vps_exec` | 执行一条远端命令 | 超时 1–600 秒；输出最多 64 KiB，带截断标记 |
| `vps_exec_batch` | 并行执行独立命令 | 最多 16 条、4 个并发；与单条执行共用当前权限和黑名单 |
| `vps_metrics` | 查询单台指标 | 可复用主窗口最近 10 秒的采样 |
| `vps_metrics_batch` | 比较多机性能 | 最多 16 台；省略主机数组使用授权范围 |
| `vps_diagnose` | 一次收集故障证据 | Linux 的系统、CPU、内存、磁盘、网络和服务诊断 |
| `vps_logs` | 服务日志 | Linux journalctl，最多 500 行 |
| `vps_read_file` | 分页读文本 | 单次最多 64 KiB；完整文件读取返回哈希 |
| `vps_write_file` | 先预览，再提交修改 | 最多 64 KiB；旧哈希校验、备份、原子替换并校验 |

执行模式包括：**只读查询**、**主窗口人工审批**、**AI 审批**、**自动执行（高风险仍拦截）** 和 **完全托管**。
