#!/usr/bin/env bash
set -euo pipefail

REPO="HANLINGVABCN/shellpilot-public"
BASE_URL="${SHELLPILOT_DOWNLOAD_BASE:-https://github.com/${REPO}/releases/latest/download}"
UPGRADE=0

for arg in "$@"; do
  case "$arg" in
    --upgrade) UPGRADE=1 ;;
    -h|--help)
      cat <<'EOF'
ShellPilot Linux 一键安装 / 升级脚本

用法:
  curl -fsSL https://raw.githubusercontent.com/HANLINGVABCN/shellpilot-public/main/install.sh | bash
  curl -fsSL https://raw.githubusercontent.com/HANLINGVABCN/shellpilot-public/main/install.sh | bash -s -- --upgrade

环境变量（可选）:
  SHELLPILOT_INSTALL_DIR   自定义安装目录（默认 root: /usr/local/bin，普通用户: ~/.local/bin）
  SHELLPILOT_DATA_DIR      自定义数据目录（默认 root: /var/lib/shellpilot，普通用户: ~/.local/share/ShellPilot）
  SHELLPILOT_NO_MENU=1     安装完成后不自动打开交互式控制台
EOF
      exit 0
      ;;
  esac
done

c_amber() { printf '\033[33;1m%s\033[0m\n' "$*"; }
c_green() { printf '\033[32;1m%s\033[0m\n' "$*"; }
c_red()   { printf '\033[31;1m%s\033[0m\n' "$*" >&2; }
c_dim()   { printf '\033[2m%s\033[0m\n' "$*"; }

OS="$(uname -s)"
if [ "$OS" != "Linux" ]; then
  c_red "此脚本仅用于 Linux 系统（当前系统：$OS）。Windows / Android 请前往 Releases 下载对应安装包。"
  exit 1
fi

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)   ASSET="shellpilot-linux-x86_64" ;;
  aarch64|arm64)  ASSET="shellpilot-linux-arm64" ;;
  *)
    c_red "暂不支持的 CPU 架构：$ARCH（目前支持 x86_64 与 arm64）"
    exit 1
    ;;
esac

if [ "$(id -u)" -eq 0 ]; then
  INSTALL_DIR="${SHELLPILOT_INSTALL_DIR:-/usr/local/bin}"
  DATA_DIR="${SHELLPILOT_DATA_DIR:-/var/lib/shellpilot}"
  IS_ROOT=1
else
  INSTALL_DIR="${SHELLPILOT_INSTALL_DIR:-$HOME/.local/bin}"
  DATA_DIR="${SHELLPILOT_DATA_DIR:-$HOME/.local/share/ShellPilot}"
  IS_ROOT=0
fi

BIN_PATH="${INSTALL_DIR}/shellpilot"

download_file() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --connect-timeout 15 -o "$dest" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    c_red "未找到 curl 或 wget，请先安装其中之一后重试。"
    exit 1
  fi
}

sha256_of() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    echo ""
  fi
}

TMPDIR="$(mktemp -d /tmp/shellpilot-install.XXXXXX)"
trap 'rm -rf "$TMPDIR"' EXIT

c_amber "=================================================="
c_amber "  ShellPilot Linux 一键安装程序 (${ARCH})"
c_amber "=================================================="

if [ -n "${SHELLPILOT_BIN_FILE:-}" ] && [ -f "${SHELLPILOT_BIN_FILE}" ]; then
  cp "${SHELLPILOT_BIN_FILE}" "${TMPDIR}/${ASSET}"
  c_dim "使用本地程序文件：${SHELLPILOT_BIN_FILE}"
else
  echo "▸ 正在下载 ${ASSET} ..."
  download_file "${BASE_URL}/${ASSET}" "${TMPDIR}/${ASSET}"
  echo "▸ 正在校验 SHA256 ..."
  if download_file "${BASE_URL}/SHA256SUMS.txt" "${TMPDIR}/SHA256SUMS.txt" 2>/dev/null; then
    EXPECTED="$(awk -v f="${ASSET}" '$2 == f || $2 == "*"f {print $1; exit}' "${TMPDIR}/SHA256SUMS.txt")"
    ACTUAL="$(sha256_of "${TMPDIR}/${ASSET}")"
    if [ -n "$EXPECTED" ] && [ -n "$ACTUAL" ]; then
      if [ "$EXPECTED" != "$ACTUAL" ]; then
        c_red "SHA256 校验失败！下载文件可能已损坏。"
        c_red "期望：$EXPECTED"
        c_red "实际：$ACTUAL"
        exit 1
      fi
      c_green "✓ SHA256 校验通过"
    fi
  else
    c_dim "未获取到 SHA256SUMS.txt，跳过校验。"
  fi
fi

chmod 755 "${TMPDIR}/${ASSET}"
mkdir -p "${INSTALL_DIR}" "${DATA_DIR}"

WAS_RUNNING_SYSTEMD=0
WAS_RUNNING_DAEMON=0

if [ "$IS_ROOT" -eq 1 ] && [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
  if systemctl is-active --quiet shellpilot.service 2>/dev/null; then
    WAS_RUNNING_SYSTEMD=1
    echo "▸ 检测到服务正在运行，平滑停止旧进程..."
    systemctl stop shellpilot.service || true
  fi
elif [ -x "${BIN_PATH}" ] && [ -f "${DATA_DIR}/shellpilot.pid" ]; then
  WAS_RUNNING_DAEMON=1
  echo "▸ 检测到后台进程正在运行，平滑停止旧进程..."
  "${BIN_PATH}" --data "${DATA_DIR}" stop >/dev/null 2>&1 || true
fi

mv -f "${TMPDIR}/${ASSET}" "${BIN_PATH}"
chmod 755 "${BIN_PATH}"
c_green "✓ 程序已安装至：${BIN_PATH}"

if [ "$IS_ROOT" -eq 1 ] && [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
  mkdir -p /etc/shellpilot
  printf 'SHELLPILOT_DATA=%s\n' "${DATA_DIR}" > /etc/shellpilot/env
  cat > /etc/systemd/system/shellpilot.service <<EOF
[Unit]
Description=ShellPilot Remote Web & MCP Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=-/etc/shellpilot/env
ExecStart=${BIN_PATH} serve
Restart=always
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable shellpilot.service >/dev/null 2>&1 || true
  c_green "✓ 已配置 systemd 后台服务与开机自启（数据目录：${DATA_DIR}）"
  if [ "$WAS_RUNNING_SYSTEMD" -eq 1 ]; then
    systemctl start shellpilot.service
    c_green "✓ 已自动恢复运行服务"
  fi
elif [ "$WAS_RUNNING_DAEMON" -eq 1 ]; then
  "${BIN_PATH}" --data "${DATA_DIR}" start || true
fi

echo ""
c_green "安装完成！随时在终端输入以下一个词即可打开中文交互控制台："
echo ""
c_amber "    shellpilot"
echo ""

case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *)
    c_dim "提示：${INSTALL_DIR} 暂未加入 PATH，可运行：export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac

if [ "$UPGRADE" -eq 0 ] && [ "${SHELLPILOT_NO_MENU:-0}" != "1" ] && [ -r /dev/tty ] && [ -w /dev/tty ]; then
  echo "▸ 正在进入 ShellPilot 中文交互控制台..."
  exec "${BIN_PATH}" --data "${DATA_DIR}" </dev/tty >/dev/tty 2>&1
fi
