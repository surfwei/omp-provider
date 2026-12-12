import { execFile } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import dayjs from "dayjs";
import XE from "xe-utils";
import { Document, parseDocument } from "yaml";

const execFileAsync = promisify(execFile);

/** Environment for child omp processes, without the Bun shim variable. */
function ompEnv() {
	const { BUN_BE_BUN, ...rest } = process.env;
	return { ...rest, PI_CODING_AGENT_DIR: AGENT_DIR };
}

/** Environment variable name shape accepted by omp for provider credentials. */
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;

/** Provider id shape accepted by omp models.yml. */
const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]*$/i;

/** Agent directory that owns config.yml and models.yml. */
export const AGENT_DIR = process.env.PI_CODING_AGENT_DIR
	? process.env.PI_CODING_AGENT_DIR
	: join(homedir(), ".omp", "agent");

/** Global omp configuration file. */
export const CONFIG_PATH = join(AGENT_DIR, "config.yml");

/** Custom provider and model definitions. */
export const MODELS_PATH = join(AGENT_DIR, "models.yml");

/** Cached model catalog payload and the time it was fetched. */
let catalogCache = { at: 0, value: null };

/** Trim a scalar to a string, preserving empty values. */
function scalar(value) {
	return value === undefined || value === null ? "" : String(value).trim();
}

/** Format a timestamp used in backup file names. */
function stamp() {
	return dayjs().format("YYYYMMDD-HHmmss");
}

/** Read a UTF-8 file, returning a fallback when it does not exist. */
function readText(path, fallback = "") {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return fallback;
	}
}

/** Load a YAML document while refusing to overwrite a malformed file. */
function loadDoc(path, fallbackObject) {
	const text = readText(path);
	if (!text.trim()) return { doc: new Document(fallbackObject), exists: false };
	const doc = parseDocument(text, { keepSourceTokens: true });
	if (doc.errors.length > 0) {
		throw new Error(`${path} 不是有效的 YAML：${doc.errors[0].message}`);
	}
	return { doc, exists: true };
}

/** Return the document as plain JavaScript data. */
function plain(doc) {
	try {
		return doc.toJS({ maxAliasCount: 100 }) ?? {};
	} catch {
		return {};
	}
}

/** Back up a file before rewriting it, keeping the five newest backups. */
function backup(path) {
	if (!existsSync(path)) return;
	const backupPath = `${path}.${stamp()}.bak`;
	copyFileSync(path, backupPath);
	if (process.platform !== "win32") chmodSync(backupPath, 0o600);
	const prefix = `${basename(path)}.`;
	const backups = readdirSync(AGENT_DIR)
		.filter(name => name.startsWith(prefix) && name.endsWith(".bak"))
		.sort()
		.reverse();
	for (const name of backups.slice(5)) {
		try {
			unlinkSync(join(AGENT_DIR, name));
		} catch {
			// A backup that cannot be pruned is harmless.
		}
	}
}

/** Write a file atomically with restrictive permissions. */
function writeAtomic(path, text) {
	mkdirSync(AGENT_DIR, { recursive: true, mode: 0o700 });
	const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
	const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(temp, text, { encoding: "utf8", mode });
	if (process.platform !== "win32") chmodSync(temp, mode);
	renameSync(temp, path);
}

/** Force block style so rewritten files stay readable and diff-friendly. */
function blockStyle(node) {
	if (!node || typeof node !== "object") return;
	if ("flow" in node) node.flow = false;
	if (Array.isArray(node.items)) {
		for (const item of node.items) {
			blockStyle(item.key);
			blockStyle(item.value);
		}
	}
	if (node.value) blockStyle(node.value);
}

/** Persist a YAML document, backing up the previous file first. */
function saveDoc(path, doc) {
	backup(path);
	blockStyle(doc.contents);
	const text = doc.toString({ lineWidth: 0, indent: 2 });
	writeAtomic(path, text.endsWith("\n") ? text : `${text}\n`);
}

/** Describe an API key without exposing a literal secret to the browser. */
export function maskApiKey(value) {
	const key = scalar(value);
	if (!key) return { set: false, kind: "none", display: "" };
	if (key.startsWith("!")) return { set: true, kind: "command", display: "!command" };
	if (ENV_NAME_RE.test(key)) return { set: true, kind: "env", display: key };
	const tail = key.length > 4 ? key.slice(-4) : key;
	return { set: true, kind: "literal", display: `••••${tail}` };
}

/** Parse a JSON object submitted by the page, rejecting arrays and scalars. */
function parseObject(value, label) {
	if (value === undefined || value === null || value === "") return undefined;
	let parsed = value;
	if (typeof value === "string") {
		try {
			parsed = JSON.parse(value);
		} catch (error) {
			throw new Error(`${label} 必须是有效的 JSON：${error.message}`);
		}
	}
	if (!XE.isPlainObject(parsed)) throw new Error(`${label} 必须是 JSON 对象`);
	return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/** Validate and clean one model row. */
function sanitizeModel(row, index) {
	const id = scalar(row.id);
	if (!id) throw new Error(`第 ${index + 1} 个模型：缺少 id`);
	const model = { id };
	const name = scalar(row.name);
	if (name) model.name = name;
	const api = scalar(row.api);
	if (api) model.api = api;
	model.reasoning = Boolean(row.reasoning);
	const input = Array.isArray(row.input) ? row.input.filter(item => item === "text" || item === "image") : [];
	model.input = input.length > 0 ? input : ["text"];
	if (row.contextWindow !== "" && row.contextWindow !== undefined && row.contextWindow !== null) {
		const contextWindow = Number(row.contextWindow);
		if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) {
			throw new Error(`模型 ${id}：contextWindow 必须为正整数`);
		}
		model.contextWindow = contextWindow;
	}
	if (row.maxTokens !== "" && row.maxTokens !== undefined && row.maxTokens !== null) {
		const maxTokens = Number(row.maxTokens);
		if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
			throw new Error(`模型 ${id}：maxTokens 必须为正整数`);
		}
		model.maxTokens = maxTokens;
	}
	const cost = {
		input: Number(row.costInput || 0),
		output: Number(row.costOutput || 0),
		cacheRead: Number(row.costCacheRead || 0),
		cacheWrite: Number(row.costCacheWrite || 0),
	};
	if (Object.values(cost).some(value => !Number.isFinite(value) || value < 0)) {
		throw new Error(`模型 ${id}：价格必须为非负数`);
	}
	if (Object.values(cost).some(value => value > 0)) model.cost = cost;
	const compat = parseObject(row.compat, `模型 ${id} 的 compat`);
	if (compat) model.compat = compat;
	return model;
}

/** Return the shape the page uses for one provider. */
function publicProvider(id, entry, builtinModels, custom) {
	const keyMeta = maskApiKey(entry.apiKey);
	const models = Array.isArray(entry.models) ? entry.models : [];
	return {
		id,
		custom,
		builtin: Array.isArray(builtinModels) && builtinModels.length > 0,
		baseUrl: scalar(entry.baseUrl),
		api: scalar(entry.api) || (scalar(entry.type) ? "openai-completions" : ""),
		type: scalar(entry.type),
		auth: scalar(entry.auth) || "apiKey",
		apiKey: keyMeta,
		headers: entry.headers ?? {},
		compat: entry.compat ?? {},
		models: XE.clone(models, true),
		modelCount: models.length || (Array.isArray(builtinModels) ? builtinModels.length : 0),
		catalogModels: Array.isArray(builtinModels) ? builtinModels : [],
	};
}

/** Fetch omp's current model catalog, cached briefly for page refreshes. */
export async function getCatalog(force = false) {
	if (!force && catalogCache.value && Date.now() - catalogCache.at < 15_000) {
		return catalogCache.value;
	}
	const omp = process.env.OMP_BIN || "omp";
	try {
		const { stdout } = await execFileAsync(omp, ["models", "--no-extensions", "--json"], {
			env: ompEnv(),
			timeout: 20_000,
			maxBuffer: 8 * 1024 * 1024,
		});
		const payload = JSON.parse(stdout);
		const models = Array.isArray(payload.models) ? payload.models : [];
		const value = { models, error: null };
		catalogCache = { at: Date.now(), value };
		return value;
	} catch (error) {
		const value = {
			models: [],
			error: error.stderr?.trim() || error.message || "omp models 执行失败",
		};
		catalogCache = { at: Date.now(), value };
		return value;
	}
}

/** Read both omp files and assemble the complete page state. */
export async function getState() {
	const modelsFile = loadDoc(MODELS_PATH, { providers: {} });
	const configFile = loadDoc(CONFIG_PATH, {});
	const modelsData = plain(modelsFile.doc);
	const configData = plain(configFile.doc);
	const catalog = await getCatalog();
	const disabledProviders = Array.isArray(configData.disabledProviders)
		? configData.disabledProviders.filter(entry => typeof entry === "string")
		: [];
	const catalogByProvider = new Map();
	for (const model of catalog.models) {
		if (!catalogByProvider.has(model.provider)) catalogByProvider.set(model.provider, []);
		catalogByProvider.get(model.provider).push(model);
	}

	const customProviders = modelsData.providers ?? {};
	const providers = [];
	for (const [id, entry] of Object.entries(customProviders)) {
		providers.push(publicProvider(id, entry ?? {}, catalogByProvider.get(id) ?? [], true));
	}
	for (const [id, models] of catalogByProvider) {
		if (customProviders[id]) continue;
		providers.push(publicProvider(id, { models: [] }, models, false));
	}
	for (const provider of providers) provider.disabled = disabledProviders.includes(provider.id);
	providers.sort((a, b) => {
		if (a.custom !== b.custom) return a.custom ? -1 : 1;
		return a.id.localeCompare(b.id);
	});

	return {
		agentDir: AGENT_DIR,
		modelsPath: MODELS_PATH,
		configPath: CONFIG_PATH,
		providers,
		roles: configData.modelRoles ?? {},
		catalog: { error: catalog.error, count: catalog.models.length },
		disabledProviders,
		modelOptions: catalog.models
			.filter(model => model.kind === "chat" && !disabledProviders.includes(model.provider))
			.map(model => ({
				selector: model.selector,
				name: model.name || model.id,
				provider: model.provider,
				id: model.id,
			})),
		savedAt: dayjs().format("YYYY-MM-DD HH:mm:ss"),
	};
}

/** Save one provider entry into models.yml. */
export async function saveProvider(payload) {
	const id = scalar(payload.id).toLowerCase();
	if (!PROVIDER_ID_RE.test(id)) {
		throw new Error("提供商 ID 必须以字母或数字开头，只能包含字母、数字、点、下划线或短横线");
	}
	const { doc } = loadDoc(MODELS_PATH, { providers: {} });
	const current = plain(doc).providers?.[id] ?? {};
	const baseUrl = scalar(payload.baseUrl);
	const api = scalar(payload.api) || "openai-completions";
	const type = scalar(payload.type);
	const auth = scalar(payload.auth) || "apiKey";
	let apiKey = scalar(payload.apiKey);
	if (!apiKey && current.apiKey) apiKey = current.apiKey;
	if (apiKey && payload.apiKeyMode === "env" && !ENV_NAME_RE.test(apiKey)) {
		throw new Error("环境变量名应类似 MIMO_API_KEY");
	}
	const headers = parseObject(payload.headers, "Headers");
	const compat = parseObject(payload.compat, "Compat");
	const models = Array.isArray(payload.models) ? payload.models.map(sanitizeModel) : [];
	if (models.length > 0 && !baseUrl) throw new Error("声明模型时必须填写 baseUrl");
	if (!baseUrl && !apiKey && !headers && !compat && models.length === 0) {
		throw new Error("请至少填写 baseUrl、API key、headers 或一个模型");
	}

	const entry = {};
	if (baseUrl) entry.baseUrl = baseUrl;
	if (api) entry.api = api;
	if (apiKey) entry.apiKey = apiKey;
	if (auth && auth !== "apiKey") entry.auth = auth;
	if (type) entry.type = type;
	if (headers) entry.headers = headers;
	if (compat) entry.compat = compat;
	if (models.length > 0) entry.models = models;

	doc.setIn(["providers", id], entry);
	saveDoc(MODELS_PATH, doc);
	return getState();
}

/** Remove one provider from models.yml. */
export async function deleteProvider(id) {
	const providerId = scalar(id);
	const { doc, exists } = loadDoc(MODELS_PATH, { providers: {} });
	if (!exists || !plain(doc).providers?.[providerId]) {
		throw new Error(`models.yml 中没有提供商 ${providerId}`);
	}
	doc.deleteIn(["providers", providerId]);
	saveDoc(MODELS_PATH, doc);
	return getState();
}

/** Enable or disable a provider through config.yml disabledProviders. */
export async function setProviderDisabled(id, disabled) {
	const providerId = scalar(id);
	if (!providerId) throw new Error("提供商 ID 不能为空");
	const { doc } = loadDoc(CONFIG_PATH, {});
	const current = plain(doc).disabledProviders;
	const entries = Array.isArray(current) ? current : [];
	const next = entries.filter(entry => !(typeof entry === "string" && entry === providerId));
	if (disabled) next.push(providerId);
	doc.setIn(["disabledProviders"], next);
	saveDoc(CONFIG_PATH, doc);
	return getState();
}

/** Merge model role assignments into config.yml. */
export async function saveRoles(roles) {
	if (!XE.isPlainObject(roles)) throw new Error("roles 必须是对象");
	const { doc } = loadDoc(CONFIG_PATH, {});
	const current = plain(doc).modelRoles ?? {};
	const next = { ...current };
	for (const [role, selector] of Object.entries(roles)) {
		const value = scalar(selector);
		if (value) next[role] = value;
		else delete next[role];
	}
	doc.setIn(["modelRoles"], next);
	saveDoc(CONFIG_PATH, doc);
	return getState();
}

/** Return masked contents of both configuration files. */
export function previewFiles() {
	const mask = text =>
		text.replace(/(\bapiKey\s*:\s*)(["']?)([^"'\s,}\]]+)\2/g, (line, prefix, quote, value) => {
			if (ENV_NAME_RE.test(value) || value.startsWith("!")) return line;
			return `${prefix}${quote}••••${value.slice(-4)}${quote}`;
		});
	return {
		models: mask(readText(MODELS_PATH)),
		config: mask(readText(CONFIG_PATH)),
		modelsPath: MODELS_PATH,
		configPath: CONFIG_PATH,
	};
}

/** Run omp's own models command to validate the edited files. */
export async function validateConfig() {
	const omp = process.env.OMP_BIN || "omp";
	const started = Date.now();
	try {
		const { stdout, stderr } = await execFileAsync(omp, ["models", "--no-extensions"], {
			env: ompEnv(),
			timeout: 20_000,
			maxBuffer: 8 * 1024 * 1024,
		});
		const warned = /validation failed|^Warning:/im.test(`${stdout}\n${stderr}`);
		return { ok: !warned, code: 0, stdout, stderr, ms: Date.now() - started };
	} catch (error) {
		return {
			ok: false,
			code: error.code ?? 1,
			stdout: error.stdout ?? "",
			stderr: error.stderr ?? error.message ?? "omp models 执行失败",
			ms: Date.now() - started,
		};
	}
}

/** Resolve an API key from an env var name, a literal, or the stored entry. */
function resolveKey(value, fallback) {
	const key = scalar(value) || scalar(fallback);
	if (!key) return "";
	if (ENV_NAME_RE.test(key)) return process.env[key] || "";
	if (key.startsWith("!")) return "";
	return key;
}

/** Resolve the target and headers for a provider /models probe. */
function probeTarget(payload) {
	const id = scalar(payload.id);
	const { doc } = loadDoc(MODELS_PATH, { providers: {} });
	const current = plain(doc).providers?.[id] ?? {};
	const baseUrl = scalar(payload.baseUrl) || scalar(current.baseUrl);
	if (!baseUrl) throw new Error("获取模型前必须填写 baseUrl");
	const apiKey = resolveKey(payload.apiKey, current.apiKey);
	if (!apiKey) throw new Error("没有可用的 API Key");
	const headers = parseObject(payload.headers, "Headers") ?? current.headers ?? {};
	const url = `${baseUrl.replace(/\/+$/, "")}/models`;
	const requestHeaders = { accept: "application/json", ...headers };
	if (!Object.keys(headers).some(key => key.toLowerCase() === "authorization")) {
		requestHeaders.authorization = `Bearer ${apiKey}`;
	}
	if (url.includes("xiaomimimo.com") && !Object.keys(headers).some(key => key.toLowerCase() === "api-key")) {
		requestHeaders["api-key"] = apiKey;
	}
	return { url, headers: requestHeaders };
}

/** Convert a model-list field to a positive integer, or undefined. */
function positiveNumber(...values) {
	for (const value of values) {
		const number = Number(value);
		if (Number.isSafeInteger(number) && number > 0) return number;
	}
	return undefined;
}

/** Infer input modalities from OpenRouter-style metadata. */
function modelInput(item) {
	const modalities =
		item?.architecture?.input_modalities ??
		item?.input_modalities ??
		item?.architecture?.modality ??
		item?.modality;
	if (Array.isArray(modalities)) {
		const input = modalities.filter(value => value === "text" || value === "image");
		if (input.length > 0) return input;
	}
	if (typeof modalities === "string") {
		if (modalities.includes("image")) return ["text", "image"];
		if (modalities.includes("text")) return ["text"];
	}
	return undefined;
}

/** Read a provider model list and enrich it with omp catalog metadata. */
export async function fetchProviderModels(payload) {
	const { url, headers } = probeTarget(payload);
	const started = Date.now();
	try {
		const response = await fetch(url, {
			headers,
			signal: AbortSignal.timeout(10_000),
		});
		const ms = Date.now() - started;
		const text = await response.text();
		if (!response.ok) {
			return { ok: false, status: response.status, ms, models: [], count: 0, error: text.slice(0, 400) };
		}
		let list = [];
		try {
			const body = JSON.parse(text);
			list = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : Array.isArray(body) ? body : [];
		} catch {
			return { ok: false, status: response.status, ms, models: [], count: 0, error: "接口返回的不是 JSON" };
		}
		const catalog = await getCatalog();
		const providerId = scalar(payload.id);
		const byProviderAndId = new Map();
		const byId = new Map();
		for (const model of catalog.models) {
			byProviderAndId.set(`${model.provider}/${model.id}`, model);
			if (!byId.has(model.id)) byId.set(model.id, model);
		}
		const seen = new Set();
		const models = list
			.map(item => {
				const id = scalar(item?.id ?? item?.name);
				if (!id || seen.has(id)) return null;
				seen.add(id);
				const ref = byProviderAndId.get(`${providerId}/${id}`) ?? byId.get(id);
				const reasoning =
					ref?.reasoning ??
					(Array.isArray(item?.supported_parameters) &&
						item.supported_parameters.some(value => /reason/i.test(String(value))));
				return {
					id,
					name: scalar(item?.name ?? item?.display_name) || ref?.name || id,
					contextWindow: positiveNumber(
						item?.context_length,
						item?.context_window,
						item?.max_context_length,
						item?.max_model_len,
						item?.max_input_tokens,
						item?.top_provider?.context_length,
						ref?.contextWindow,
					),
					maxTokens: positiveNumber(
						item?.max_completion_tokens,
						item?.max_output_tokens,
						item?.output_token_limit,
						item?.top_provider?.max_completion_tokens,
						ref?.maxTokens,
					),
					reasoning: Boolean(reasoning),
					input: modelInput(item) ?? ref?.input ?? ["text"],
					source: ref ? "omp" : "provider",
				};
			})
			.filter(Boolean);
		models.sort((a, b) => a.id.localeCompare(b.id));
		return { ok: true, status: response.status, ms, models, count: models.length, error: null };
	} catch (error) {
		return { ok: false, status: 0, ms: Date.now() - started, models: [], count: 0, error: error.message };
	}
}

/** Probe a provider's /models endpoint without spending chat tokens. */
export async function testProvider(payload) {
	const result = await fetchProviderModels(payload);
	return {
		ok: result.ok,
		status: result.status,
		ms: result.ms,
		count: result.count,
		sample: result.models.slice(0, 8).map(model => model.id),
		error: result.error,
	};
}
