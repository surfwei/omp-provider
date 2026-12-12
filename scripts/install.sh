#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_DIR="${HOME}/.local/bin"
MARK_BEGIN="# >>> omp provider configuration >>>"
MARK_END="# <<< omp provider configuration <<<"

cd "$ROOT"

if command -v pnpm >/dev/null 2>&1; then
  pnpm install --reporter=silent
elif command -v bun >/dev/null 2>&1; then
  bun install
elif command -v omp >/dev/null 2>&1; then
  BUN_BE_BUN=1 omp install
else
  echo "需要 pnpm、bun 或 omp 安装依赖。" >&2
  exit 1
fi

mkdir -p "$BIN_DIR"
ln -sfn "$ROOT/bin/omp-provider" "$BIN_DIR/omp-provider"
chmod +x "$ROOT/bin/omp-provider" "$ROOT/bin/omp-provider.js"

install_shell_block() {
  local file="$1"
  [ -f "$file" ] || return 0
  if ! grep -qF "$MARK_BEGIN" "$file" 2>/dev/null; then
    {
      printf '\n%s\n' "$MARK_BEGIN"
      printf '%s\n' 'if [ -x "$HOME/.local/bin/omp-provider" ]; then'
      printf '%s\n' '  omp() {'
      printf '%s\n' '    if [ "${1:-}" = "provider" ]; then'
      printf '%s\n' '      shift'
      printf '%s\n' '      command "$HOME/.local/bin/omp-provider" "$@"'
      printf '%s\n' '    else'
      printf '%s\n' '      command omp "$@"'
      printf '%s\n' '    fi'
      printf '%s\n' '  }'
      printf '%s\n' 'fi'
      printf '%s\n' "$MARK_END"
    } >> "$file"
  fi
  if ! printf '%s' ":$PATH:" | grep -qF ":$BIN_DIR:"; then
    printf '\n# Added by omp-provider\nexport PATH="%s:$PATH"\n' "$BIN_DIR" >> "$file"
  fi
}

install_shell_block "$HOME/.bashrc"
if [ -f "$HOME/.zshrc" ] || [ "$(basename "${SHELL:-}")" = "zsh" ]; then
  touch "$HOME/.zshrc"
  install_shell_block "$HOME/.zshrc"
fi

if [ "$(uname -s)" = "Linux" ]; then
  APPS_DIR="${HOME}/.local/share/applications"
  mkdir -p "$APPS_DIR"
  cat > "$APPS_DIR/omp-provider.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=OMP Provider
Name[zh_CN]=OMP 提供商配置
Comment=IBM Carbon-style provider configuration for omp
Comment[zh_CN]=IBM Carbon 风格的 omp 提供商配置页
Exec=${BIN_DIR}/omp-provider
Terminal=true
Icon=applications-development
Categories=Development;
Keywords=omp;provider;model;config;
DESKTOP
  chmod 644 "$APPS_DIR/omp-provider.desktop"
  command -v update-desktop-database >/dev/null && update-desktop-database "$APPS_DIR" 2>/dev/null || true
fi

if [ "$(uname -s)" = "Darwin" ]; then
  APPS_DIR="${HOME}/Applications"
  mkdir -p "$APPS_DIR"
  cat > "$APPS_DIR/OMP Provider.command" <<COMMAND
#!/bin/sh
exec "$BIN_DIR/omp-provider"
COMMAND
  chmod +x "$APPS_DIR/OMP Provider.command"
fi

if command -v omp >/dev/null 2>&1; then
  omp plugin link "$ROOT" >/dev/null 2>&1 || echo "警告：omp plugin link 失败，但 CLI 仍可用。"
fi

echo "omp-provider 已安装。"
echo "  可执行文件：$BIN_DIR/omp-provider"
if [ "$(uname -s)" = "Linux" ]; then
  echo "  应用菜单：OMP Provider"
elif [ "$(uname -s)" = "Darwin" ]; then
  echo "  macOS 应用：$HOME/Applications/OMP Provider.command"
fi
echo "  Shell：重启终端，或运行 source ~/.bashrc / source ~/.zshrc"
echo "  用法：omp-provider   （前台运行，Ctrl+C 停止；后台运行加 --detach）"
echo "  也可在已加载 shell 配置的交互式 bash/zsh 中运行：omp provider"
