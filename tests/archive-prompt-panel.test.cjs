"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const ArchivePrompt = require("../extension/src/archive-prompt-core.js");
const History = require("../extension/src/history-core.js"), Probe = require("../extension/src/core.js");
const source = fs.readFileSync(path.join(__dirname, "../extension/src/panel.js"), "utf8");
const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function setup({ callbacks = {}, write, core = ArchivePrompt } = {}) {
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
    set innerHTML(_) { throw new Error("File data must never be rendered as HTML"); }
  }
  const document = { getElementById: id => nodes.find(node => node.id === id), createElement: tag => new Element(tag),
    createDocumentFragment: () => new Element("fragment"), querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    body: new Element("body"), documentElement: new Element("html") };
  const state = { writes: [], forbidden: [] };
  const forbid = name => () => { state.forbidden.push(name); throw new Error(`File prompts must not use ${name}`); };
  const sandbox = { document, URL, structuredClone, ZetaArchivePromptCore: core,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    window: { innerHeight: 1000, innerWidth: 1000, addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText(text) { state.writes.push(text); return write ? write(text) : Promise.resolve(); } } },
    fetch: forbid("fetch"), chrome: { runtime: { sendMessage: forbid("runtime") }, storage: { local: { get: forbid("get"), set: forbid("set") } } } };
  vm.runInNewContext(source, sandbox, { filename: "panel.js" });
  const panel = sandbox.ZetaProbePanel.mount({ onMemoryImportPreview: forbid("import preview"), onMemoryImportApply: forbid("import apply"),
    onMemoryContextBuild: forbid("saved context"), onMemoryAdd: forbid("add memory"), ...callbacks });
  const action = name => nodes.find(node => node.dataset.archivePromptAction === name);
  const field = name => nodes.find(node => node.name === name);
  const status = nodes.find(node => node.dataset.archivePromptStatus === "true");
  const dispatch = (node, name) => { for (const cb of node.listeners[name] || []) cb({ preventDefault() {} }); };
  return { panel, nodes, state, action, field, status, dispatch,
    click: name => dispatch(action(name), "click"),
    file(file) { action("file").files = file ? [file] : []; dispatch(action("file"), "change"); },
    load(value = archive(), name = "chat-partial.json") {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      action("file").files = [{ name, size: Buffer.byteLength(text), async text() { return text; } }]; dispatch(action("file"), "change");
    } };
}
function archive({ status = "partial", roomKey = "https://zeta-ai.io:file-room", count = 13, reason = "처음 메시지는 확인되지 않았습니다." } = {}) {
  const capture = History.createCapture({ roomKey, observationId: "file-observation", collectionId: "file-collection", startedAt: 1000 });
  const messages = Array.from({ length: count }, (_, index) => {
    const text = `원문 ${index + 1} · 😀 <script>데이터</script>`;
    return { messageId: `message-${index + 1}`, role: index % 2 ? "user" : "assistant", text, version: 1, hash: Probe.hashText(text), variantKey: null };
  });
  capture.addBatch(messages);
  return capture.finish({ status, reason, topReached: true,
    ...(status === "complete" ? { startEvidence: { kind: "user-confirmed", messageId: messages[0].messageId },
      endEvidence: { kind: "observed-latest-position", messageId: messages.at(-1).messageId } } : {}) });
}
const pinned = Object.freeze({ id: "pinned-original", text: "원래 고정 기억", pinned: true, revision: 1, category: "character", reviewStatus: "accepted", origin: "manual", source: null });
const review = (extra = {}) => ({ roomKey: "https://zeta-ai.io:live-room", memoryRevision: 1, memories: [pinned], memoryLoading: false, ...extra });

test("file-only partial archive selection, preview, build and copy work with no room or API", async () => {
  const ui = setup(), data = archive();
  ui.panel.updateReview(review({ roomKey: "", memoryLoading: true }));
  ui.panel.updateExtraction({ enabled: false, canExtract: false, canCreatePrompt: false });
  assert.equal(ui.action("file").disabled, false); assert.equal(ui.action("build").disabled, true);
  ui.load(data, "<img src=x onerror=alert(1)>.json"); await settle();
  assert.equal(ui.action("build").disabled, false); assert.equal(ui.action("copy").disabled, true);
  assert.equal(ui.field("archivePromptText").value, "");
  assert.match(ui.nodes.find(n => n.dataset.archivePromptCounts).textContent, /메시지 13개 · 사용자 6개 · AI 7개/);
  assert.match(ui.nodes.find(n => n.dataset.archivePromptScope).textContent, /부분 수집/);
  assert.ok(ui.nodes.find(n => n.dataset.archivePromptSource).textContent.includes("<img src=x onerror=alert(1)>.json"));
  ui.click("build"); await settle();
  assert.equal(ui.field("archivePromptText").value, ArchivePrompt.build(data).text);
  assert.equal(ui.field("archivePromptText").readOnly, true);
  assert.equal(ui.state.writes.length, 0);
  ui.click("copy"); await settle();
  assert.deepEqual(ui.state.writes, [ArchivePrompt.build(data).text]);
  assert.deepEqual(ui.state.forbidden, []);
  assert.match(ui.status.textContent, /복사했습니다/);
});

test("complete and cancelled files retain their actual collection scope in the preview and prompt", async () => {
  for (const status of ["complete", "cancelled"]) {
    const ui = setup(), value = archive({ status }); ui.load(value); await settle();
    ui.click("build"); await settle();
    assert.equal(ui.field("archivePromptText").value, ArchivePrompt.build(value).text);
    assert.match(ui.nodes.find(n => n.dataset.archivePromptScope).textContent, status === "complete" ? /수집 당시/ : /수집 중단본/);
  }
});

test("choosing another file clears old output immediately and rejects malformed data", async () => {
  const ui = setup(); ui.load(); await settle(); ui.click("build"); await settle();
  ui.load("{invalid JSON");
  assert.equal(ui.field("archivePromptText").value, ""); assert.equal(ui.action("copy").disabled, true);
  await settle(); assert.equal(ui.action("build").disabled, true); assert.match(ui.status.textContent, /JSON/);
  assert.deepEqual(ui.state.forbidden, []);
});

test("oversized files are rejected before reading, and failed reads cannot revive old output", async () => {
  const ui = setup(); let reads = 0;
  ui.file({ size: ArchivePrompt.MAX_FILE_BYTES + 1, text() { reads++; return "{}"; } }); await settle();
  assert.equal(reads, 0); assert.match(ui.status.textContent, /16 MiB/);
  ui.load(); await settle(); ui.click("build"); await settle();
  ui.file({ size: 100, async text() { throw new Error("파일 읽기 실패"); } }); await settle();
  assert.match(ui.status.textContent, /파일 읽기 실패/); assert.equal(ui.field("archivePromptText").value, "");
  assert.equal(ui.action("build").disabled, true); assert.equal(ui.action("copy").disabled, true);
});

test("a newer file wins over an older slow read", async () => {
  const first = deferred(), ui = setup();
  ui.file({ name: "old.json", size: 100, text: () => first.promise });
  const newer = archive({ roomKey: "https://zeta-ai.io:new-file" }); ui.load(newer, "new.json"); await settle();
  first.resolve(JSON.stringify(archive({ roomKey: "https://zeta-ai.io:old-file" }))); await settle();
  ui.click("build"); await settle();
  assert.equal(ui.field("archivePromptText").value, ArchivePrompt.build(newer).text);
  assert.match(ui.nodes.find(n => n.dataset.archivePromptSource).textContent, /new\.json/);
});

test("cancel, missing selection and explicit clear discard prepared and pending file data", async () => {
  const ui = setup(); ui.load(); await settle(); ui.click("build"); await settle();
  ui.dispatch(ui.action("file"), "cancel"); assert.equal(ui.field("archivePromptText").value, "");
  assert.equal(ui.action("copy").disabled, true); assert.match(ui.status.textContent, /선택을 취소/);
  const pending = deferred(); ui.file({ size: 100, text: () => pending.promise });
  ui.click("clear"); await settle(); pending.resolve(JSON.stringify(archive())); await settle();
  assert.equal(ui.action("build").disabled, true); assert.match(ui.status.textContent, /비웠습니다/);
  ui.load(); await settle(); ui.file(null); assert.equal(ui.action("build").disabled, true);
  assert.equal(ui.field("archivePromptText").value, "");
});

test("destroyed panels discard late file results and cannot copy the old prompt", async () => {
  const pending = deferred(), ui = setup(); ui.file({ size: 100, text: () => pending.promise });
  ui.panel.destroy(); pending.resolve(JSON.stringify(archive())); await settle();
  ui.click("build"); ui.click("copy"); await settle();
  assert.equal(ui.field("archivePromptText").value, ""); assert.equal(ui.state.writes.length, 0);
});

test("file conversion preserves pinned items, unsaved drafts and explicit file identity across room changes", async () => {
  const original = JSON.stringify(pinned), ui = setup(); ui.panel.updateReview(review());
  ui.field("roomMemory").value = "아직 저장하지 않은 초안"; ui.dispatch(ui.field("roomMemory"), "input");
  const value = archive(); ui.load(value); await settle(); ui.click("build"); await settle(); ui.click("copy"); await settle();
  assert.equal(ui.field("roomMemory").value, "아직 저장하지 않은 초안");
  assert.equal(JSON.stringify(pinned), original); assert.deepEqual(ui.state.forbidden, []);
  ui.panel.updateReview(review({ roomKey: "https://zeta-ai.io:another-live-room" }));
  assert.equal(ui.field("archivePromptText").value, ArchivePrompt.build(value).text);
  assert.match(ui.nodes.find(n => n.dataset.archivePromptSource).textContent, /파일의 방: https:\/\/zeta-ai.io:file-room/);
  assert.doesNotMatch(ui.field("archivePromptText").value, /원래 고정 기억/);
});

test("clipboard failure selects the full prompt and provides manual copy instructions", async () => {
  const ui = setup({ write: async () => { throw new Error("clipboard denied"); } });
  ui.load(); await settle(); ui.click("build"); await settle(); ui.click("copy"); await settle();
  assert.equal(ui.field("archivePromptText").focused, true); assert.equal(ui.field("archivePromptText").selected, true);
  assert.match(ui.status.textContent, /Ctrl\+C/); assert.doesNotMatch(ui.status.textContent, /복사했습니다/);
});

test("copying is serialized and a late clipboard failure cannot select a replacement file", async () => {
  const pending = deferred(), ui = setup({ write: () => pending.promise });
  ui.load(); await settle(); ui.click("build"); await settle(); ui.click("copy"); ui.click("copy"); await settle();
  assert.equal(ui.state.writes.length, 1); assert.equal(ui.action("file").disabled, true);
  ui.load(archive({ roomKey: "https://zeta-ai.io:new-file" })); await settle();
  pending.reject(new Error("late failure")); await settle();
  assert.equal(ui.field("archivePromptText").selected, undefined); assert.doesNotMatch(ui.status.textContent, /Ctrl\+C/);
});

test("wrong file types explain the correct input without running a memory import", async () => {
  const ui = setup(); ui.load({ kind: "zeta-memory-backup" }); await settle();
  assert.match(ui.status.textContent, /기억 백업 JSON 불러오기/); assert.equal(ui.action("build").disabled, true);
  ui.panel.updateReview(review());
  const backupFile = ui.nodes.find(n => n.dataset.memoryTransferAction === "file");
  const text = JSON.stringify(archive()); backupFile.files = [{ size: Buffer.byteLength(text), text: async () => text }];
  ui.dispatch(backupFile, "change"); await settle();
  assert.match(ui.nodes.find(n => n.dataset.memoryTransferStatus).textContent, /대화 원문 JSON 선택/);
  assert.deepEqual(ui.state.forbidden, []);
});

test("empty archives and missing core cannot enable prompt generation", async () => {
  const ui = setup(); ui.load(archive({ count: 0 })); await settle();
  assert.equal(ui.action("build").disabled, true); assert.match(ui.status.textContent, /0개/);
  const unavailable = setup({ core: null }); assert.equal(unavailable.action("file").disabled, true);
  assert.match(unavailable.status.textContent, /불러오지 못했습니다/);
});
