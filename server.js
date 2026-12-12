import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dayjs from "dayjs";
import {
	AGENT_DIR,
	CONFIG_PATH,
	MODELS_PATH,
	deleteProvider,
	fetchProviderModels,
	getState,
	previewFiles,
	saveProvider,
	saveRoles,
	setProviderDisabled,
	testProvider,
	validateConfig,
} from "./lib/store.js";
import { STATE_FILE } from "./lib/cli.js";

/** Absolute public directory served to the browser. */
const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "public");

/** Idle lifetime of the detached server, in milliseconds. */
const IDLE_MS = 30 * 60 * 1000;

/** MIME types for the three static assets. */
const MIME = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".svg": "image/svg+xml",
};

/** Last request time, used by the idle timer. */
let lastActivity = Date.now();

/** Live Bun server handle, if any. */
let server = null;

/** Build a JSON response with no-store headers. */
function json(data, status = 200) {
	return new Response(JSON.stringify(data), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
		},
	});
}

/** Read a static asset while refusing path traversal. */
function asset(pathname) {
	const file = normalize(join(PUBLIC_DIR, pathname === "/" ? "index.html" : pathname));
	if (!file.startsWith(PUBLIC_DIR) || !existsSync(file)) return null;
	return new Response(readFileSync(file), {
		headers: {
			"content-type": MIME[extname(file)] ?? "application/octet-stream",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
		},
	});
}

/** Parse a JSON request body with a small size cap. */
async function body(request) {
	const length = Number(request.headers.get("content-length") || 0);
	if (length > 1_000_000) throw new Error("请求体过大");
	const text = await request.text();
	if (!text) return {};
	return JSON.parse(text);
}

/** Write the runtime state file consumed by the launcher. */
function writeState(port) {
	mkdirSync(dirname(STATE_FILE), { recursive: true, mode: 0o700 });
	writeFileSync(
		STATE_FILE,
		JSON.stringify(
			{
				pid: process.pid,
				port,
				url: `http://127.0.0.1:${port}`,
				startedAt: dayjs().toISOString(),
			},
			null,
			2,
		),
		{ encoding: "utf8", mode: 0o600 },
	);
}

/** Remove the state file only when it belongs to this process. */
function clearState() {
	try {
		const state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
		if (state.pid === process.pid) unlinkSync(STATE_FILE);
	} catch {
		// Missing or unreadable state is fine during shutdown.
	}
}

/** Stop the server and exit. */
function shutdown(code = 0) {
	clearState();
	try {
		server?.stop(true);
	} catch {
		// Best effort.
	}
	process.exit(code);
}

/** Route one HTTP request. */
async function handle(request) {
	lastActivity = Date.now();
	const url = new URL(request.url);
	const pathname = url.pathname;
	const origin = request.headers.get("origin");
	if (origin) {
		let host = "";
		try {
			host = new URL(origin).host;
		} catch {
			return json({ error: "Origin 无效" }, 403);
		}
		if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
			return json({ error: "不允许跨域请求" }, 403);
		}
	}

	if (request.method === "GET" && pathname === "/api/health") {
		return json({ ok: true, pid: process.pid, agentDir: AGENT_DIR, modelsPath: MODELS_PATH, configPath: CONFIG_PATH });
	}
	if (request.method === "GET" && pathname === "/api/state") {
		return json(await getState());
	}
	if (request.method === "GET" && pathname === "/api/files") {
		return json(previewFiles());
	}
	if (request.method === "POST" && pathname === "/api/provider") {
		try {
			return json(await saveProvider(await body(request)));
		} catch (error) {
			return json({ error: error.message }, 400);
		}
	}
	if (request.method === "DELETE" && pathname.startsWith("/api/provider/")) {
		try {
			return json(await deleteProvider(decodeURIComponent(pathname.slice("/api/provider/".length))));
		} catch (error) {
			return json({ error: error.message }, 400);
		}
	}
	if (request.method === "POST" && pathname === "/api/disable") {
		try {
			const payload = await body(request);
			return json(await setProviderDisabled(payload.id, Boolean(payload.disabled)));
		} catch (error) {
			return json({ error: error.message }, 400);
		}
	}
	if (request.method === "POST" && pathname === "/api/roles") {
		try {
			const payload = await body(request);
			return json(await saveRoles(payload.roles ?? payload));
		} catch (error) {
			return json({ error: error.message }, 400);
		}
	}
	if (request.method === "POST" && pathname === "/api/models") {
		try {
			return json(await fetchProviderModels(await body(request)));
		} catch (error) {
			return json({ error: error.message }, 400);
		}
	}
	if (request.method === "POST" && pathname === "/api/test") {
		try {
			return json(await testProvider(await body(request)));
		} catch (error) {
			return json({ error: error.message }, 400);
		}
	}
	if (request.method === "POST" && pathname === "/api/validate") {
		try {
			return json(await validateConfig());
		} catch (error) {
			return json({ error: error.message }, 400);
		}
	}
	if (request.method === "POST" && pathname === "/api/quit") {
		setTimeout(() => shutdown(0), 60);
		return json({ ok: true });
	}
	if (request.method === "GET") {
		const response = asset(pathname);
		if (response) return response;
	}
	return json({ error: "未找到" }, 404);
}

/** Start the loopback server and write its state file. */
export async function startServer({ port = 4783 } = {}) {
	const listenPort = Number.isSafeInteger(port) && port >= 0 ? port : 4783;
	try {
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: listenPort,
			fetch: request =>
				handle(request).catch(error => json({ error: error.message || "内部错误" }, 500)),
		});
	} catch (error) {
		if (listenPort === 0) throw error;
		server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: request =>
				handle(request).catch(cause => json({ error: cause.message || "内部错误" }, 500)),
		});
	}
	writeState(server.port);
	setInterval(() => {
		if (Date.now() - lastActivity > IDLE_MS) shutdown(0);
	}, 60_000);
	process.on("SIGTERM", () => shutdown(0));
	process.on("SIGINT", () => shutdown(0));
	if (process.platform === "win32") process.on("SIGBREAK", () => shutdown(0));
	console.log(`omp-provider listening on http://127.0.0.1:${server.port}`);
	return server;
}

if (import.meta.main) {
	const portArg = process.argv.indexOf("--port");
	const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 4783;
	void startServer({ port });
}
