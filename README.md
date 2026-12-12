# omp-provider

IBM Carbon 风格的 omp 模型提供商本地配置页，支持 Linux / macOS / Windows。

## 安装

```bash
# Linux / macOS
bash scripts/install.sh

# Windows PowerShell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

安装后：

```bash
omp-provider
```

默认**前台运行**，终端保持占用，**Ctrl+C 停止**。后台运行加 `--detach`。

| 平台 | 应用入口 |
| --- | --- |
| Linux | 应用菜单 **OMP Provider**（打开终端） |
| macOS | `~/Applications/OMP Provider.command` |
| Windows | 开始菜单 **OMP Provider**（打开控制台） |

`omp provider` 由安装脚本写入 bash / zsh / PowerShell 配置；脚本、非交互 shell 或未加载配置的旧终端里请直接用 `omp-provider`。

命令会在 `127.0.0.1` 启动仅限本机回环访问的服务，并在浏览器中打开页面。页面会写入：

- `~/.omp/agent/models.yml` — 提供商与模型定义
- `~/.omp/agent/config.yml` — `modelRoles`

`PI_CODING_AGENT_DIR` 可覆盖 agent 目录。服务空闲 30 分钟后自动退出，每次写入保留最近 5 份备份。

内置提供商来自 omp 的模型目录，不能从 `models.yml` 删除；页面用 `config.yml` 的 `disabledProviders` 停用/启用它们。自定义提供商可以直接删除。

「自动获取模型」会请求提供商的 `/models`，列出可选模型并支持搜索、全选和勾选添加；已知模型 ID 会自动补齐 omp 目录中的上下文、最大输出、推理和视觉参数。内置提供商未填 baseUrl 时直接使用 omp 目录，接口失败时也会回退到目录。

## 平台实现

| 部分 | Linux | macOS | Windows |
| --- | --- | --- | --- |
| 启动器 | `bin/omp-provider`（POSIX） | 同左 | `bin/omp-provider.cmd` |
| 运行时 | omp 内嵌 Bun，缺失时用 `bun` | 同左 | 同左 |
| 浏览器 | `xdg-open` | `open` | `cmd /c start` |
| 缓存 | `$XDG_CACHE_HOME` 或 `~/.cache` | `~/Library/Caches` | `%LOCALAPPDATA%` |
| Shell 转发 | bash / zsh | zsh / bash | PowerShell profile |
| 应用入口 | `.desktop` | `.command` | 开始菜单快捷方式 |

`omp` 本身不支持插件注册 CLI 子命令，因此 `omp provider` 由 shell 函数转发；omp 会话内使用 `/provider`。

## 插件组成

- `bin/omp-provider` — POSIX 前台启动器
- `bin/omp-provider.cmd` — Windows 前台启动器
- `bin/omp-provider.js` — 服务 CLI
- `extension.js` — omp 扩展，注册 `/provider`
- `public/` — Carbon 风格页面，无构建步骤
- `scripts/install.sh` / `scripts/install.ps1` — 安装脚本

## 开发

```bash
pnpm install
bun bin/omp-provider.js --no-open
XDG_CACHE_HOME=/tmp/omp-provider-cache PI_CODING_AGENT_DIR=/tmp/agent bun bin/omp-provider.js --no-open
```
