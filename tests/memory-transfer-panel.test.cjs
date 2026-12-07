"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../extension/src/panel.js"), "utf8");
const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function setup(callbacks = {}, write) {
  const nodes = [];
  class Element {
    constructor(tag = "div") {
      this.tagName = tag.toUpperCase(); this.textContent = ""; this.value = ""; this.dataset = {}; this.style = {};
      this.attributes = {}; this.children = []; this.listeners = {}; this.disabled = false; this.hidden = false;
      this.isConnected = true; this.scrollTop = this.scrollHeight = this.clientHeight = 0; nodes.push(this);
    }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    addEventListener(name, cb) { (this.listeners[name] ??= []).push(cb); }
    removeEventListener() {}
    attachShadow() { this.shadowRoot = new Element("shadow"); return this.shadowRoot; }
    querySelectorAll(selector) {
      const tags = selector.split(",").map(value => value.trim().toUpperCase());
      return this.children.flatMap(child => [...(tags.includes(child.tagName) ? [child] : []), ...child.querySelectorAll(selector)]);
    }
    focus() { this.focused = true; }
    select() { this.selected = true; }
    remove() { this.isConnected = false; }
  }
  const document = { getElementById: id => nodes.find(node => node.id === id), createElement: tag => new Element(tag),
    createDocumentFragment: () => new Element("fragment"), querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    body: new Element("body"), documentElement: new Element("html") };
  const state = { writes: [] };
  const sandbox = { document, URL, structuredClone, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    window: { innerHeight: 1000, innerWidth: 1000, addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText(text) { state.writes.push(text); return write ? write(text) : Promise.resolve(); } } },
    fetch() { throw new Error("A memory transfer must not make an external API request"); } };
  vm.runInNewContext(source, sandbox, { filename: "panel.js" });
  const panel = sandbox.ZetaProbePanel.mount(callbacks);
  const action = name => nodes.find(node => node.dataset.memoryTransferAction === name);
  const field = name => nodes.find(node => node.name === name);
  const status = nodes.find(node => node.dataset.memoryTransferStatus === "true");
  const dispatch = (node, name) => { for (const cb of node.listeners[name] || []) cb({ preventDefault() {} }); };
  return { panel, nodes, state, action, field, status, dispatch,
    click: name => dispatch(action(name), "click"),
    load(text = "{\"kind\":\"zeta-memory-backup\"}", size = 100) {
      action("file").files = [{ size, async text() { return text; } }]; dispatch(action("file"), "change");
    } };
}
const item = { id: "memory-pinned", text: "고정된 약속", pinned: true, revision: 1, category: "promise", reviewStatus: "accepted", origin: "manual", source: null };
const review = (extra = {}) => ({ roomKey: "room-a", memoryRevision: 1, memories: [item], memoryLoading: false, ...extra });
const summary = () => ({ added: 1, duplicates: 1, conflicts: 1, pinnedConflicts: 1, restoredTopic: false,
  items: [{ id: item.id, text: "<script>외부 파일의 고정 기억 수정 시도</script>", status: "conflict", reason: "고정된 ID 충돌 · 현재 기억 유지" }] });
const context = () => ({ json: '{"kind":"zeta-memory-context","accepted":["약속"]}', prompt: "다음 기억으로 검토해 주세요.\n약속", sourceSignature: "room-signature" });
function ready(callbacks = {}, write) {
  const ui = setup({ onMemoryBackupExport: async () => ({ state: "complete", filename: "reports/backup.json" }),
    onMemoryImportPreview: async () => ({ summary: summary(), expectedSnapshot: "snapshot-a" }),
    onMemoryImportApply: async () => ({ room: { roomKey: "room-a" }, summary: summary() }),
    onMemoryContextBuild: async () => context(), onMemoryContextValidate: async () => true,
    onMemoryContextDownload: async () => ({ state: "complete", filename: "reports/context.json" }), ...callbacks }, write);
  ui.panel.updateReview(review()); return ui;
}
test("saved-memory transfers are enabled without observed messages or automatic extraction", () => {
  const ui = ready(); ui.panel.updateExtraction({ enabled: false, canExtract: false, canCreatePrompt: false });
  assert.equal(ui.action("backup").disabled, false); assert.equal(ui.action("file").disabled, false);
  assert.equal(ui.action("build-context").disabled, false);
  assert.equal(ui.field("memoryTransferIncludePending").checked, false);
  assert.equal(ui.field("memoryTransferIncludeTopic").checked, true);
  assert.equal(ui.nodes.find(node => node.dataset.memoryTransferSection).open, false);
  const unavailable = setup(); unavailable.panel.updateReview(review());
  assert.equal(unavailable.action("backup").disabled, true); assert.equal(unavailable.action("build-context").disabled, true);
});
test("backup downloads are explicit, serialized and distinguish starting from completion", async () => {
  let calls = 0; const pending = deferred();
  const ui = ready({ onMemoryBackupExport: () => { calls++; return pending.promise; } });
  ui.click("backup"); ui.click("backup"); await settle();
  assert.equal(calls, 1); assert.equal(ui.action("backup").disabled, true);
  pending.resolve({ state: "in_progress", filename: "backup.json" }); await settle();
  assert.match(ui.status.textContent, /저장 시작/); assert.doesNotMatch(ui.status.textContent, /저장 완료/);
});
test("file preview reports pinned conflicts without applying or changing an unsaved memory draft", async () => {
  let applies = 0, read;
  const ui = ready({ onMemoryImportPreview: async text => { read = text; return { summary: summary(), expectedSnapshot: "snapshot-a" }; },
    onMemoryImportApply: async () => { applies++; return { room: { roomKey: "room-a" }, summary: summary() }; } });
  ui.field("roomMemory").value = "사용자가 작성 중인 기억"; ui.dispatch(ui.field("roomMemory"), "input");
  ui.load("백업 JSON 원문"); await settle();
  assert.equal(read, "백업 JSON 원문"); assert.equal(applies, 0); assert.equal(ui.action("import").disabled, false);
  assert.match(ui.nodes.find(node => node.dataset.memoryTransferImportSummary).textContent, /ID 충돌.*고정 1/);
  assert.ok(ui.nodes.some(node => node.textContent.includes("<script>외부 파일")));
  assert.equal(ui.field("roomMemory").value, "사용자가 작성 중인 기억");
  ui.click("import"); await settle(); assert.equal(applies, 1);
  assert.equal(ui.field("roomMemory").value, "사용자가 작성 중인 기억");
  assert.match(ui.status.textContent, /불러오기 완료/);
});
test("import remains successful when its own storage refresh arrives before its callback", async () => {
  let received; const ui = ready({ onMemoryImportApply: async payload => {
    received = payload; ui.panel.updateReview(review({ memoryRevision: 2, memories: [item, { ...item, id: "new" }] }));
    return { room: { roomKey: "room-a" }, summary: summary() };
  } });
  ui.load("selected-file"); await settle(); ui.click("import"); await settle();
  assert.deepEqual({ ...received }, { text: "selected-file", expectedSnapshot: "snapshot-a" });
  assert.match(ui.status.textContent, /불러오기 완료/); assert.equal(ui.action("import").disabled, true);
});
test("oversized files are rejected before file.text and invalid JSON never enables apply", async () => {
  let reads = 0, previews = 0;
  const ui = ready({ onMemoryImportPreview: async () => { previews++; throw new Error("JSON 형식 오류"); } });
  ui.action("file").files = [{ size: 1048577, async text() { reads++; return "{}"; } }];
  ui.dispatch(ui.action("file"), "change"); await settle();
  assert.equal(reads, 0); assert.equal(previews, 0); assert.match(ui.status.textContent, /1 MiB/);
  ui.load("broken JSON"); await settle(); assert.equal(previews, 1);
  assert.equal(ui.action("import").disabled, true); assert.match(ui.status.textContent, /JSON 형식 오류/);
});
test("cancelled file selection clears the preview and does not mutate memories", async () => {
  const ui = ready(); ui.load(); await settle();
  ui.dispatch(ui.action("file"), "cancel"); await settle();
  assert.equal(ui.action("import").disabled, true); assert.match(ui.status.textContent, /선택을 취소/);
  ui.action("file").files = []; ui.dispatch(ui.action("file"), "change"); await settle();
  assert.equal(ui.action("import").disabled, true);
});
test("room and same-room content changes invalidate imports and discard late file reads", async () => {
  const pending = deferred(); let previews = 0;
  const ui = ready({ onMemoryImportPreview: async () => { previews++; return { summary: summary(), expectedSnapshot: "snapshot-a" }; } });
  ui.load(); await settle(); ui.panel.updateReview(review({ memories: [{ ...item, text: "변경된 기억" }] }));
  assert.equal(ui.action("import").disabled, true);
  ui.action("file").files = [{ size: 100, text: () => pending.promise }]; ui.dispatch(ui.action("file"), "change");
  ui.panel.updateReview(review({ roomKey: "room-b" })); pending.resolve("late file"); await settle();
  assert.equal(previews, 1); assert.equal(ui.action("import").disabled, true);
});
test("AI JSON and prompt build use selected options and copy only on an explicit validated click", async () => {
  let options, validations = 0, downloads = 0;
  const ui = ready({ onMemoryContextBuild: async value => { options = value; return context(); },
    onMemoryContextValidate: async () => { validations++; return true; },
    onMemoryContextDownload: async value => { downloads++; assert.equal(value.json, context().json); return { state: "complete", filename: "context.json" }; } });
  ui.field("memoryTransferIncludePending").checked = true; ui.field("memoryTransferIncludeTopic").checked = false;
  ui.field("memoryTransferTask").value = "새 대사의 약속 시각을 검토해 줘";
  ui.click("build-context"); await settle();
  assert.deepEqual({ ...options }, { includePending: true, includeTopic: false, taskText: "새 대사의 약속 시각을 검토해 줘" });
  assert.equal(ui.field("memoryTransferJson").value, context().json); assert.equal(ui.state.writes.length, 0);
  ui.click("copy-json"); await settle(); ui.click("copy-context-prompt"); await settle();
  assert.deepEqual(ui.state.writes, [context().json, context().prompt]); assert.equal(validations, 2);
  ui.click("download-context"); await settle(); assert.equal(downloads, 1); assert.match(ui.status.textContent, /저장 완료/);
});
test("changed topic at copy boundary invalidates generated data without writing clipboard", async () => {
  const ui = ready({ onMemoryContextValidate: async () => false });
  ui.click("build-context"); await settle(); ui.click("copy-json"); await settle();
  assert.equal(ui.state.writes.length, 0); assert.equal(ui.field("memoryTransferJson").value, "");
  assert.match(ui.status.textContent, /기억이나 주제/);
});
test("editing AI options or changing memory invalidates data and late responses", async () => {
  const pending = deferred(); const ui = ready({ onMemoryContextBuild: () => pending.promise });
  ui.click("build-context"); await settle(); ui.field("memoryTransferTask").value = "바뀐 요청";
  ui.dispatch(ui.field("memoryTransferTask"), "input"); pending.resolve(context()); await settle();
  assert.equal(ui.field("memoryTransferJson").value, ""); assert.equal(ui.action("copy-json").disabled, true);
  ui.click("build-context"); await settle(); ui.panel.updateReview(review({ memoryRevision: 2 }));
  assert.equal(ui.action("copy-json").disabled, true);
});
test("clipboard failure selects the requested output and never claims automatic copying", async () => {
  const ui = ready({}, async () => { throw new Error("clipboard denied"); });
  ui.click("build-context"); await settle(); ui.click("copy-context-prompt"); await settle();
  assert.equal(ui.field("memoryTransferPrompt").selected, true); assert.equal(ui.field("memoryTransferPrompt").focused, true);
  assert.match(ui.status.textContent, /Ctrl\+C/); assert.doesNotMatch(ui.status.textContent, /복사했습니다/);
});
test("destroyed panel discards delayed AI results", async () => {
  const pending = deferred(); const ui = ready({ onMemoryContextBuild: () => pending.promise });
  ui.click("build-context"); await settle(); ui.panel.destroy(); pending.resolve(context()); await settle();
  assert.equal(ui.field("memoryTransferJson").value, ""); assert.equal(ui.state.writes.length, 0);
});

test("returning to the original room does not revive a late import completion", async () => {
  const pending = deferred(); const ui = ready({ onMemoryImportApply: () => pending.promise });
  ui.load(); await settle(); ui.click("import"); await settle();
  ui.panel.updateReview(review({ roomKey: "room-b" })); ui.panel.updateReview(review());
  pending.resolve({ room: { roomKey: "room-a" }, summary: summary() }); await settle();
  assert.doesNotMatch(ui.status.textContent, /불러오기 완료/); assert.equal(ui.action("import").disabled, true);
});
