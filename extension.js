import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Package root, used to find the launcher from any working directory. */
const ROOT = dirname(fileURLToPath(import.meta.url));

/** Launcher executed as Bun inside the omp binary. */
const BIN = join(ROOT, "bin", "omp-provider.js");

/**
 * Start the provider page without blocking the agent.
 * @returns {void}
 */
function launch() {
	const child = spawn(process.execPath, [BIN], {
		detached: true,
		stdio: "ignore",
		env: { ...process.env, BUN_BE_BUN: "1" },
		windowsHide: true,
	});
	child.unref();
}

export default function providerExtension(pi) {
	pi.setLabel("提供商配置");
	pi.registerCommand("provider", {
		description: "打开 IBM 风格的提供商配置页",
		handler: async (_args, ctx) => {
			try {
				launch();
				ctx.ui.notify("提供商配置页正在浏览器中打开", "info");
			} catch (error) {
				ctx.ui.notify(`无法启动 omp-provider：${error.message}`, "warning");
			}
		},
	});
}
