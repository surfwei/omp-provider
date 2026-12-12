#!/usr/bin/env bun
import { runCli } from "../lib/cli.js";

/**
 * Entry point for the detached omp provider configuration server.
 * @returns {Promise<void>}
 */
async function main() {
	try {
		await runCli(process.argv.slice(2));
	} catch (error) {
		console.error(`omp-provider: ${error.message}`);
		process.exitCode = 1;
	}
}

void main();
