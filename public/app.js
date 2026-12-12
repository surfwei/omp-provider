/** Current page state loaded from the server. */
const state = {
	providers: [],
	roles: {},
	modelOptions: [],
	agentDir: "",
	modelsPath: "",
	configPath: "",
	catalogError: null,
	selectedId: null,
	isNew: true,
	busy: false,
	availableModels: [],
	selectedModels: new Set(),
};

/** Short alias for querySelector. */
const $ = selector => document.querySelector(selector);

/** Short alias for querySelectorAll. */
const $$ = selector => Array.from(document.querySelectorAll(selector));

/** Role definitions shown on the roles panel. */
const ROLE_HELP = {
	default: "主 Agent 模型",
	smol: "快速子任务与轻量工作",
	slow: "深度分析与审查",
};

/** Chinese labels used by the breadcrumb. */
const PANEL_LABELS = {
	providers: "提供商",
	roles: "模型角色",
	files: "原始文件",
	validate: "校验",
};

/** Escape a value before inserting it into an HTML template. */
function escapeHtml(value) {
	return String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

/** Show a transient Carbon-style notification. */
function toast(message, kind = "info") {
	const node = $("#toast");
	node.textContent = message;
	node.className = `toast ${kind === "error" ? "is-error" : kind === "success" ? "is-success" : ""}`;
	node.hidden = false;
	clearTimeout(toast.timer);
	toast.timer = setTimeout(() => {
		node.hidden = true;
	}, 4200);
}

/** Call a JSON API route and surface its error message. */
async function api(path, options = {}) {
	const response = await fetch(path, {
		headers: { "content-type": "application/json" },
		...options,
	});
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
	return data;
}

/** Set a select value, adding an option when the saved value is not in the list. */
function setSelect(selector, value) {
	const select = $(selector);
	if (value && !Array.from(select.options).some(option => option.value === value)) {
		select.add(new Option(value, value));
	}
	select.value = value || "";
}

/** Set a line of feedback beside an action button. */
function setStateText(selector, text, isError = false) {
	const node = $(selector);
	node.textContent = text;
	node.style.color = isError ? "var(--red)" : "";
}

/** Render the provider table. */
function renderProviders() {
	const rows = state.providers
		.map(provider => {
			const active = provider.id === state.selectedId ? " is-selected" : "";
			const disabled = provider.disabled ? " is-disabled" : "";
			const source = provider.custom ? "自定义" : "内置";
			const sourceClass = provider.custom ? "tag-blue" : "tag-gray";
			return `<tr class="provider-row${active}${disabled}" data-id="${escapeHtml(provider.id)}" tabindex="0">
        <td><span class="provider-name"><strong>${escapeHtml(provider.id)}</strong><code>${escapeHtml(provider.baseUrl || "继承 omp 默认配置")}</code></span></td>
        <td>${escapeHtml(provider.api || "—")}</td>
        <td class="num">${provider.modelCount || 0}</td>
        <td><span class="tag ${sourceClass}">${source}</span>${provider.disabled ? '<span class="tag tag-red">已停用</span>' : ""}</td>
      </tr>`;
		})
		.join("");
	$("#provider-rows").innerHTML = rows;
	$("#provider-empty").hidden = state.providers.length > 0;
	$("#provider-count").textContent = String(state.providers.length);
}

/** Return the provider currently selected in the table. */
function selectedProvider() {
	return state.providers.find(provider => provider.id === state.selectedId) ?? null;
}

/** Build one editable model row. */
function modelRowHtml(model = {}) {
	const input = Array.isArray(model.input) ? model.input : ["text"];
	const cost = model.cost ?? {};
	return `<tr data-model>
    <td><input data-field="id" type="text" value="${escapeHtml(model.id || "")}" placeholder="mimo-v2.6-pro" spellcheck="false"></td>
    <td><input data-field="name" type="text" value="${escapeHtml(model.name || "")}" placeholder="MiMo V2.6 Pro"></td>
    <td class="num"><input data-field="contextWindow" type="number" min="1" value="${escapeHtml(model.contextWindow || "")}" placeholder="1048576"></td>
    <td class="num"><input data-field="maxTokens" type="number" min="1" value="${escapeHtml(model.maxTokens || "")}" placeholder="131072"></td>
    <td><span class="flag">
      <label><input data-field="reasoning" type="checkbox"${model.reasoning ? " checked" : ""}> 推理</label>
      <label><input data-field="image" type="checkbox"${input.includes("image") ? " checked" : ""}> 视觉</label>
    </span></td>
    <td class="num"><span class="cost">
      <input data-field="costInput" type="number" min="0" step="0.01" value="${escapeHtml(cost.input || 0)}" title="输入价格 / 百万 token">
      <input data-field="costOutput" type="number" min="0" step="0.01" value="${escapeHtml(cost.output || 0)}" title="输出价格 / 百万 token">
    </span></td>
    <td><button class="icon-btn" type="button" data-remove-model title="移除模型">×</button></td>
  </tr>`;
}

/** Render editable model rows for the selected provider. */
function renderModels(models = []) {
	$("#model-rows").innerHTML = models.map(modelRowHtml).join("");
	$("#model-empty").hidden = models.length > 0;
}

/** Append one empty model row. */
function addModelRow(model = {}) {
	$("#model-rows").insertAdjacentHTML("beforeend", modelRowHtml(model));
	$("#model-empty").hidden = true;
}

/** Format a token count for the model picker. */
function formatTokens(value) {
	const number = Number(value);
	if (!Number.isFinite(number) || number <= 0) return "—";
	if (number >= 1_048_576) return `${Number((number / 1_048_576).toFixed(1))}M`;
	return `${Math.round(number / 1024)}K`;
}

/** Return model IDs already present in the editor. */
function existingModelIds() {
	return new Set(collectModels().map(model => model.id).filter(Boolean));
}

/** Return fetched models matching the current search box. */
function visibleModels() {
	const query = ($("#model-search").value || "").trim().toLowerCase();
	if (!query) return state.availableModels;
	return state.availableModels.filter(
		model => model.id.toLowerCase().includes(query) || String(model.name || "").toLowerCase().includes(query),
	);
}

/** Refresh selected count, select-all and add button state. */
function updateModelSelection() {
	const existing = existingModelIds();
	const selectable = visibleModels().filter(model => !existing.has(model.id));
	const selected = selectable.filter(model => state.selectedModels.has(model.id));
	const all = $("#model-select-all");
	all.checked = selectable.length > 0 && selected.length === selectable.length;
	all.indeterminate = selected.length > 0 && selected.length < selectable.length;
	$("#model-selected-count").textContent = `已选 ${state.selectedModels.size} 个，共 ${state.availableModels.length} 个`;
	$("#btn-modal-add").disabled = state.selectedModels.size === 0;
}

/** Render the fetched model list. */
function renderModelList() {
	const existing = existingModelIds();
	const models = visibleModels();
	$("#model-list").innerHTML =
		models.length > 0
			? models
					.map(model => {
						const isExisting = existing.has(model.id);
						const checked = !isExisting && state.selectedModels.has(model.id) ? " checked" : "";
						const disabled = isExisting ? " disabled" : "";
						const tags = [
							model.source === "omp" ? '<span class="tag tag-gray">目录参数</span>' : "",
							model.reasoning ? '<span class="tag tag-blue">推理</span>' : "",
							Array.isArray(model.input) && model.input.includes("image")
								? '<span class="tag tag-blue">视觉</span>'
								: "",
							isExisting ? '<span class="tag tag-green">已添加</span>' : "",
						]
							.filter(Boolean)
							.join("");
						return `<label class="model-option${isExisting ? " is-existing" : ""}">
              <input type="checkbox" data-model-pick="${escapeHtml(model.id)}"${checked}${disabled}>
              <span class="model-option-main"><strong>${escapeHtml(model.id)}</strong><small>${escapeHtml(model.name || "")}</small></span>
              <span class="model-option-meta">${formatTokens(model.contextWindow)} / ${formatTokens(model.maxTokens)}</span>
              <span class="model-option-tags">${tags}</span>
            </label>`;
					})
					.join("")
			: '<div class="empty small">没有匹配的模型。</div>';
	updateModelSelection();
}

/** Open the model picker with a fetched list. */
function openModelModal(models, meta) {
	state.availableModels = models;
	const existing = existingModelIds();
	state.selectedModels = new Set(models.filter(model => !existing.has(model.id)).map(model => model.id));
	$("#model-modal-meta").textContent = meta;
	$("#model-search").value = "";
	$("#model-modal").hidden = false;
	document.body.classList.add("modal-open");
	renderModelList();
	$("#model-search").focus();
}

/** Close the model picker. */
function closeModelModal() {
	$("#model-modal").hidden = true;
	document.body.classList.remove("modal-open");
	state.availableModels = [];
	state.selectedModels = new Set();
}

/** Fetch models for the current provider and open the picker. */
async function fetchModels() {
	const provider = selectedProvider();
	const payload = {
		id: $("#f-id").value.trim(),
		baseUrl: $("#f-baseurl").value.trim(),
		apiKey: $("#f-apikey").value.trim(),
		headers: $("#f-headers").value.trim(),
	};
	if (!payload.baseUrl && provider?.catalogModels?.length) {
		openModelModal(
			provider.catalogModels,
			`来自 omp 模型目录 · ${provider.catalogModels.length} 个模型`,
		);
		return;
	}
	const button = $("#btn-fetch-models");
	const label = button.textContent;
	button.disabled = true;
	button.textContent = "获取中…";
	try {
		const result = await api("/api/models", { method: "POST", body: JSON.stringify(payload) });
		if (!result.ok) throw new Error(result.error || `HTTP ${result.status}`);
		if (result.models.length === 0) throw new Error("接口没有返回模型");
		openModelModal(
			result.models,
			`来自 /models · ${result.models.length} 个模型 · HTTP ${result.status} · ${result.ms} ms`,
		);
	} catch (error) {
		if (provider?.catalogModels?.length) {
			openModelModal(
				provider.catalogModels,
				`接口不可用，使用 omp 模型目录 · ${provider.catalogModels.length} 个模型`,
			);
			toast(`接口获取失败：${error.message}，已改用 omp 目录`, "warning");
		} else {
			toast(error.message, "error");
		}
	} finally {
		button.disabled = false;
		button.textContent = label;
	}
}

/** Add the checked models to the editor. */
function addSelectedModels() {
	const existing = existingModelIds();
	const models = state.availableModels.filter(model => state.selectedModels.has(model.id) && !existing.has(model.id));
	if (models.length === 0) return;
	for (const model of models) addModelRow(model);
	closeModelModal();
	toast(`已添加 ${models.length} 个模型`, "success");
}

/** Read the models table into API payload rows. */
function collectModels() {
	return $$("#model-rows tr").map(row => {
		const get = field => row.querySelector(`[data-field="${field}"]`);
		return {
			id: get("id").value.trim(),
			name: get("name").value.trim(),
			contextWindow: get("contextWindow").value,
			maxTokens: get("maxTokens").value,
			reasoning: get("reasoning").checked,
			input: get("image").checked ? ["text", "image"] : ["text"],
			costInput: get("costInput").value,
			costOutput: get("costOutput").value,
		};
	});
}

/** Fill the editor form for one provider, or clear it for a new entry. */
function renderEditor(provider) {
	if (!$("#model-modal").hidden) closeModelModal();
	const isNew = !provider;
	const editing = provider ?? {
		id: "",
		baseUrl: "",
		api: "openai-completions",
		auth: "apiKey",
		type: "",
		headers: {},
		compat: {},
		models: [],
		apiKey: { set: false, kind: "none", display: "" },
		custom: false,
		builtin: false,
	};

	$("#editor-title").textContent = isNew ? "新建提供商" : editing.id;
	$("#editor-tag").textContent = isNew ? "新建" : editing.disabled ? "已停用" : editing.custom ? "自定义" : "内置";
	$("#editor-tag").className = `tag ${isNew ? "tag-blue" : editing.disabled ? "tag-red" : editing.custom ? "tag-blue" : "tag-gray"}`;
	$("#f-id").value = editing.id || "";
	$("#f-id").disabled = !isNew;
	$("#f-baseurl").value = editing.baseUrl || "";
	setSelect("#f-api", editing.api || "openai-completions");
	$("#f-type").value = editing.type || "";
	setSelect("#f-auth", editing.auth || "apiKey");
	$("#f-headers").value = Object.keys(editing.headers ?? {}).length > 0 ? JSON.stringify(editing.headers, null, 2) : "";
	$("#f-compat").value = Object.keys(editing.compat ?? {}).length > 0 ? JSON.stringify(editing.compat, null, 2) : "";
	$("#f-apikey").value = editing.apiKey?.kind === "env" ? editing.apiKey.display : "";
	$("#f-apikeymode").value = editing.apiKey?.kind === "literal" ? "literal" : "env";

	const hint = $("#f-apikey-hint");
	if (!isNew && editing.apiKey?.set) {
		hint.textContent = `已保存：${editing.apiKey.display}。留空则保留现有凭证。`;
	} else {
		hint.textContent = "可填写环境变量名或字面量 Key。";
	}

	const models = isNew ? [] : editing.models;
	renderModels(models);
	const catalogModels = !isNew && editing.builtin && !editing.custom ? editing.catalogModels ?? [] : [];
	$("#catalog-models").hidden = catalogModels.length === 0;
	$("#catalog-model-rows").innerHTML = catalogModels
		.map(
			model => `<tr>
        <td><code>${escapeHtml(model.id)}</code></td>
        <td>${escapeHtml(model.name || "")}</td>
        <td class="num">${escapeHtml(model.contextWindow || "—")}</td>
        <td class="num">${escapeHtml(model.maxTokens || "—")}</td>
        <td>${escapeHtml(Array.isArray(model.thinking) ? model.thinking.join(", ") : "—")}</td>
      </tr>`,
		)
		.join("");
	$("#models-hint").textContent = editing.custom
		? "声明该提供商提供的模型 ID。"
		: editing.builtin
			? "内置提供商：默认继承目录中的模型；在这里添加行会显式声明模型。"
			: "声明该提供商提供的模型 ID。";
	$("#btn-delete").disabled = isNew || !editing.custom;
	$("#btn-delete").textContent = editing.builtin ? "删除自定义覆盖" : "删除提供商";
	const disableButton = $("#btn-disable");
	disableButton.hidden = isNew || !editing.builtin;
	disableButton.textContent = editing.disabled ? "启用内置提供商" : "停用内置提供商";
	const note = $("#provider-note");
	note.hidden = isNew || !editing.builtin;
	note.textContent = editing.builtin
		? `内置提供商来自 omp 模型目录，不能从 models.yml 删除。停用会写入 config.yml 的 disabledProviders。${
				editing.custom ? "“删除自定义覆盖”只移除 models.yml 中的覆盖项，内置提供商仍保留。" : ""
			}`
		: "";
	$("#test-output").hidden = true;
	setStateText("#save-state", "");
}

/** Select a provider in the table and open its editor. */
function selectProvider(id) {
	state.selectedId = id;
	state.isNew = false;
	renderProviders();
	renderEditor(selectedProvider());
}

/** Clear the editor for a new provider entry. */
function newProvider() {
	state.selectedId = null;
	state.isNew = true;
	renderProviders();
	renderEditor(null);
	addModelRow();
	$("#f-id").focus();
}

/** Populate the three role selectors from the catalog. */
function renderRoles() {
	const options = state.modelOptions
		.slice()
		.sort((a, b) => a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name));
	for (const role of Object.keys(ROLE_HELP)) {
		const select = $(`#role-${role}`);
		const current = state.roles[role] || "";
		const known = options.some(option => option.selector === current);
		const extra = current && !known ? `<option value="${escapeHtml(current)}">${escapeHtml(current)}（缺失）</option>` : "";
		const grouped = [];
		let provider = null;
		for (const option of options) {
			if (option.provider !== provider) {
				if (provider) grouped.push("</optgroup>");
				provider = option.provider;
				grouped.push(`<optgroup label="${escapeHtml(provider)}">`);
			}
			grouped.push(
				`<option value="${escapeHtml(option.selector)}">${escapeHtml(option.name)} — ${escapeHtml(option.id)}</option>`,
			);
		}
		if (provider) grouped.push("</optgroup>");
		select.innerHTML = `<option value="">— 未设置 —</option>${extra}${grouped.join("")}`;
		select.value = current;
	}
	if (state.catalogError) {
		toast(`无法加载模型目录：${state.catalogError}`, "error");
	}
}

/** Load both configuration files into the raw view. */
async function loadFiles() {
	try {
		const files = await api("/api/files");
		$("#file-models-path").textContent = files.modelsPath;
		$("#file-config-path").textContent = files.configPath;
		$("#file-models").textContent = files.models || "（文件尚不存在）";
		$("#file-config").textContent = files.config || "（文件尚不存在）";
	} catch (error) {
		toast(error.message, "error");
	}
}

/** Load the complete page state and render every panel. */
async function load() {
	const data = await api("/api/state");
	Object.assign(state, data);
	state.catalogError = data.catalog?.error ?? null;
	if (state.selectedId && !state.providers.some(provider => provider.id === state.selectedId)) {
		state.selectedId = null;
		state.isNew = true;
	}
	$("#header-agent").textContent = state.agentDir;
	$("#rail-agent").textContent = state.agentDir;
	renderProviders();
	renderRoles();
	if (state.selectedId) {
		renderEditor(selectedProvider());
	} else {
		renderEditor(null);
		if ($$("#model-rows tr").length === 0) addModelRow();
	}
}

/** Save the editor form as a provider entry. */
async function saveProvider(event) {
	event.preventDefault();
	if (state.busy) return;
	const id = $("#f-id").value.trim().toLowerCase();
	if (!id) return toast("请填写提供商 ID", "error");
	const models = collectModels();
	if (state.isNew && models.length === 0) return toast("新提供商至少需要一个模型", "error");
	const apiKey = $("#f-apikey").value.trim();
	if (apiKey && $("#f-apikeymode").value === "env" && !/^[A-Z_][A-Z0-9_]*$/.test(apiKey)) {
		return toast("环境变量名应类似 MIMO_API_KEY", "error");
	}
	const payload = {
		id,
		baseUrl: $("#f-baseurl").value.trim(),
		api: $("#f-api").value,
		apiKey,
		apiKeyMode: $("#f-apikeymode").value,
		type: $("#f-type").value.trim(),
		auth: $("#f-auth").value,
		headers: $("#f-headers").value.trim(),
		compat: $("#f-compat").value.trim(),
		models,
	};
	state.busy = true;
	setStateText("#save-state", "正在保存…");
	try {
		const data = await api("/api/provider", { method: "POST", body: JSON.stringify(payload) });
		Object.assign(state, data);
		state.catalogError = data.catalog?.error ?? null;
		state.selectedId = id;
		state.isNew = false;
		renderProviders();
		renderRoles();
		renderEditor(selectedProvider());
		setStateText("#save-state", `已保存 · ${data.savedAt}`);
		toast(`已保存 ${id}`, "success");
	} catch (error) {
		setStateText("#save-state", error.message, true);
		toast(error.message, "error");
	} finally {
		state.busy = false;
	}
}

/** Delete the selected provider after confirmation. */
async function deleteProvider() {
	const provider = selectedProvider();
	if (!provider?.custom) return;
	const wasBuiltin = provider.builtin;
	const message = wasBuiltin
		? `从 models.yml 删除 ${provider.id} 的自定义覆盖？内置提供商仍会保留。`
		: `从 models.yml 删除提供商 ${provider.id}？`;
	if (!window.confirm(message)) return;
	try {
		const data = await api(`/api/provider/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
		Object.assign(state, data);
		state.catalogError = data.catalog?.error ?? null;
		state.selectedId = wasBuiltin ? provider.id : null;
		state.isNew = !wasBuiltin;
		renderProviders();
		renderEditor(selectedProvider());
		toast(wasBuiltin ? `已删除 ${provider.id} 的自定义覆盖` : `已删除 ${provider.id}`, "success");
	} catch (error) {
		toast(error.message, "error");
	}
}

/** Toggle a built-in provider through config.yml disabledProviders. */
async function toggleDisabled() {
	const provider = selectedProvider();
	if (!provider?.builtin) return;
	const disabled = !provider.disabled;
	const action = disabled ? "停用" : "启用";
	const message = disabled
		? `停用内置提供商 ${provider.id}？\n这会写入 config.yml 的 disabledProviders，重启 omp 后生效。`
		: `启用内置提供商 ${provider.id}？`;
	if (!window.confirm(message)) return;
	try {
		const data = await api("/api/disable", {
			method: "POST",
			body: JSON.stringify({ id: provider.id, disabled }),
		});
		Object.assign(state, data);
		state.catalogError = data.catalog?.error ?? null;
		state.selectedId = provider.id;
		state.isNew = false;
		renderProviders();
		renderRoles();
		renderEditor(selectedProvider());
		toast(`已${action} ${provider.id}`, "success");
	} catch (error) {
		toast(error.message, "error");
	}
}

/** Probe the current form's provider without saving it. */
async function testConnection() {
	const output = $("#test-output");
	output.hidden = false;
	output.textContent = "正在测试 /models…";
	try {
		const result = await api("/api/test", {
			method: "POST",
			body: JSON.stringify({
				id: $("#f-id").value.trim(),
				baseUrl: $("#f-baseurl").value.trim(),
				apiKey: $("#f-apikey").value.trim(),
				headers: $("#f-headers").value.trim(),
			}),
		});
		const lines = [
			`HTTP ${result.status || "—"}，耗时 ${result.ms} ms`,
			result.count === null ? "" : `返回模型数：${result.count}`,
			result.sample?.length ? `示例：${result.sample.join(", ")}` : "",
			result.error ? `错误：${result.error}` : "连接正常",
		].filter(Boolean);
		output.textContent = lines.join("\n");
		toast(result.ok ? "连接正常" : "连接失败", result.ok ? "success" : "error");
	} catch (error) {
		output.textContent = error.message;
		toast(error.message, "error");
	}
}

/** Persist the role selectors to config.yml. */
async function saveRoles() {
	const roles = Object.fromEntries($$("[data-role]").map(select => [select.dataset.role, select.value]));
	try {
		const data = await api("/api/roles", { method: "POST", body: JSON.stringify({ roles }) });
		Object.assign(state, data);
		state.catalogError = data.catalog?.error ?? null;
		setStateText("#roles-state", `已保存 · ${data.savedAt}`);
		toast("模型角色已保存", "success");
	} catch (error) {
		setStateText("#roles-state", error.message, true);
		toast(error.message, "error");
	}
}

/** Run omp's model loader and show its raw output. */
async function validate() {
	const output = $("#validate-output");
	const tag = $("#validate-tag");
	tag.textContent = "运行中";
	tag.className = "tag tag-blue";
	output.textContent = "正在运行 omp models…";
	try {
		const result = await api("/api/validate", { method: "POST", body: "{}" });
		const text = [result.stdout, result.stderr].filter(Boolean).join("\n");
		output.textContent = text || "（无输出）";
		tag.textContent = result.ok ? "通过" : "失败";
		tag.className = `tag ${result.ok ? "tag-green" : "tag-red"}`;
		toast(result.ok ? `校验通过，耗时 ${result.ms} ms` : "校验失败", result.ok ? "success" : "error");
	} catch (error) {
		output.textContent = error.message;
		tag.textContent = "失败";
		tag.className = "tag tag-red";
	}
}

/** Switch the visible rail section. */
function switchPanel(name) {
	for (const button of $$(".rail-item")) {
		button.classList.toggle("is-active", button.dataset.panel === name);
	}
	for (const panel of $$("[data-panel-section]")) {
		panel.hidden = panel.dataset.panelSection !== name;
	}
	$("#crumb").textContent = PANEL_LABELS[name] || name;
	if (name === "files") void loadFiles();
}

/** Wire every control after the document is ready. */
function bind() {
	$("#btn-refresh").addEventListener("click", () => {
		void load().then(() => toast("已刷新", "success")).catch(error => toast(error.message, "error"));
	});
	$("#btn-new").addEventListener("click", newProvider);
	$("#btn-add-model").addEventListener("click", () => addModelRow());
	$("#btn-fetch-models").addEventListener("click", fetchModels);
	$("#btn-modal-add").addEventListener("click", addSelectedModels);
	$("#model-search").addEventListener("input", renderModelList);
	$("#model-select-all").addEventListener("change", event => {
		const existing = existingModelIds();
		const selectable = visibleModels().filter(model => !existing.has(model.id));
		for (const model of selectable) {
			if (event.target.checked) state.selectedModels.add(model.id);
			else state.selectedModels.delete(model.id);
		}
		renderModelList();
	});
	$("#model-list").addEventListener("change", event => {
		const checkbox = event.target.closest("[data-model-pick]");
		if (!checkbox) return;
		if (checkbox.checked) state.selectedModels.add(checkbox.dataset.modelPick);
		else state.selectedModels.delete(checkbox.dataset.modelPick);
		updateModelSelection();
	});
	for (const node of $$("[data-close-modal]")) {
		node.addEventListener("click", closeModelModal);
	}
	document.addEventListener("keydown", event => {
		if (event.key === "Escape" && !$("#model-modal").hidden) {
			event.preventDefault();
			closeModelModal();
		}
	});
	$("#btn-test").addEventListener("click", testConnection);
	$("#btn-delete").addEventListener("click", deleteProvider);
	$("#btn-disable").addEventListener("click", toggleDisabled);
	$("#btn-save-roles").addEventListener("click", saveRoles);
	$("#btn-reload-files").addEventListener("click", loadFiles);
	$("#btn-validate").addEventListener("click", validate);
	$("#provider-form").addEventListener("submit", saveProvider);
	$("#f-apikey").addEventListener("input", event => {
		const value = event.target.value.trim();
		if (/^(sk-|tp-|ttp-)/.test(value)) $("#f-apikeymode").value = "literal";
	});
	$("#provider-rows").addEventListener("click", event => {
		const row = event.target.closest("[data-id]");
		if (row) selectProvider(row.dataset.id);
	});
	$("#provider-rows").addEventListener("keydown", event => {
		if (event.key !== "Enter" && event.key !== " ") return;
		const row = event.target.closest("[data-id]");
		if (row) {
			event.preventDefault();
			selectProvider(row.dataset.id);
		}
	});
	$("#model-rows").addEventListener("click", event => {
		const button = event.target.closest("[data-remove-model]");
		if (!button) return;
		button.closest("tr").remove();
		$("#model-empty").hidden = $$("#model-rows tr").length > 0;
	});
	for (const button of $$(".rail-item")) {
		button.addEventListener("click", () => switchPanel(button.dataset.panel));
	}
}

bind();
load().catch(error => toast(`无法加载配置：${error.message}`, "error"));
