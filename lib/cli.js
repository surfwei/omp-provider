import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute path of the package root. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Absolute path of the launcher. */
const BIN = join(ROOT, "bin", "omp-provider.js");

/** Platform-native cache directory shared by the launcher and server. */
function defaultCacheDir() {
	if (process.env.XDG_CACHE_HOME) return join(process.env.XDG_CACHE_HOME, "omp-provider");
	if (process.platform === "win32") {
		return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "omp-provider");
	}
	if (process.platform === "darwin") return join(homedir(), "Library", "Caches", "omp-provider");
	return join(homedir(), ".cache", "omp-provider");
}

/** Cache directory shared by the launcher and server. */
export const CACHE_DIR = defaultCacheDir();

/** Runtime state written by the detached server. */
export const STATE_FILE = join(CACHE_DIR, "server.json");

/** Server log used when the detached process fails early. */
export const LOG_FILE = join(CACHE_DIR, "server.log");

/** Default loopback port; the server falls back to an ephemeral port when busy. */
const DEFAULT_PORT = 4783;

/** Read the detached server's state file. */
function readState() {
	try {
		return JSON.parse(readFileSync(STATE_FILE, "utf8"));
	} catch {
		return null;
	}
}

/** Check whether a server answers its health route. */
async function health(url) {
	try {
		const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(700) });
		return response.ok;
	} catch {
		return false;
	}
}

/** Wait until a detached server has written state and answers health. */
async function waitForServer(timeoutMs = 10_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const state = readState();
		if (state?.url && (await health(state.url))) return state;
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	return null;
}

/** Start the detached server process. */
function startDetached(port) {
	mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
	const logFd = openSync(LOG_FILE, "a", 0o600);
	const child = spawn(process.execPath, [BIN, "--serve", "--port", String(port)], {
		detached: true,
		stdio: ["ignore", logFd, logFd],
		env: { ...process.env, BUN_BE_BUN: "1" },
		windowsHide: true,
	});
	child.unref();
	closeSync(logFd);
	return child;
}

/** Open a local URL in the platform browser. */
export function openBrowser(url) {
	const command =
		process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
	try {
		const child = spawn(command[0], command[1], { detached: true, stdio: "ignore", windowsHide: true });
		child.unref();
	} catch {
		// The caller still prints the URL.
	}
}

/** Parse the small CLI flag set without pulling in a dependency. */
function parseArgs(argv) {
	const options = { port: DEFAULT_PORT, open: true, serve: false, stop: false, fresh: false, detach: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--serve") options.serve = true;
		else if (arg === "--detach" || arg === "--background") options.detach = true;
		else if (arg === "--no-open") options.open = false;
		else if (arg === "--stop") options.stop = true;
		else if (arg === "--fresh") options.fresh = true;
		else if (arg === "--port") {
			options.port = Number(argv[index + 1]);
			index += 1;
		} else if (arg === "--help" || arg === "-h") options.help = true;
	}
	return options;
}

/** Print the launcher's public help. */
function printHelp() {
	console.log(`用法：omp-provider [--port 4783] [--no-open] [--detach] [--fresh] [--stop]

默认在前台运行：启动 omp 提供商配置页并在浏览器中打开，按 Ctrl+C 停止。
服务仅监听本机回环地址，空闲 30 分钟后也会自动退出。

  --port <n>   首选端口（被占用时自动改用临时端口）
  --no-open    只输出 URL，不打开浏览器
  --detach     后台运行并立即返回（别名 --background）
  --fresh      即使已有实例也启动新服务
  --stop       停止正在运行的服务
`);
}

/** Stop the running server through its quit route. */
async function stopServer() {
	const state = readState();
	if (!state?.url) {
		console.log("omp-provider 未在运行。");
		return;
	}
	try {
		await fetch(`${state.url}/api/quit`, { method: "POST", signal: AbortSignal.timeout(2000) });
	} catch {
		// The process may already be gone.
	}
	try {
		unlinkSync(STATE_FILE);
	} catch {
		// Nothing to clean up.
	}
	console.log("omp-provider 已停止。");
}

/** Run the launcher in the foreground or as a detached server. */
export async function runCli(argv) {
	const options = parseArgs(argv);
	if (options.help) {
		printHelp();
		return;
	}
	if (options.stop) {
		await stopServer();
		return;
	}
	if (options.serve) {
		const { startServer } = await import("../server.js");
		await startServer({ port: Number.isSafeInteger(options.port) ? options.port : DEFAULT_PORT });
		return;
	}

	if (!options.fresh) {
		const state = readState();
		if (state?.url && (await health(state.url))) {
			if (options.open) openBrowser(state.url);
			console.log(`omp-provider 已在运行：${state.url}`);
			console.log("如需前台重启，先运行 omp-provider --stop 再重新执行。");
			return;
		}
	}

	if (options.detach) {
		const child = startDetached(options.port);
		const state = await waitForServer();
		if (!state) {
			console.error(`omp-provider 启动失败，请查看 ${LOG_FILE}`);
			try {
				child.kill();
			} catch {
				// Best effort.
			}
			process.exitCode = 1;
			return;
		}
		if (options.open) openBrowser(state.url);
		console.log(state.url);
		return;
	}

	const { startServer } = await import("../server.js");
	const server = await startServer({ port: Number.isSafeInteger(options.port) ? options.port : DEFAULT_PORT });
	const url = `http://127.0.0.1:${server.port}`;
	if (options.open) openBrowser(url);
	console.log(`按 Ctrl+C 停止 omp-provider。`);
}
