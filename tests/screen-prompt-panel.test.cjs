"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../extension/src/panel.js"), "utf8");
const settle = async () => { for (let index = 0; index < 4; index++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
// The real panel runs against a small DOM harness; no duplicated prompt/controller logic.
function setup({ read = async () => ({ opened: true }), write, missingCallback = false, options = {}, onRequestOpen,
  onExtractMemory, onOpenMemoryExtractionSettings, onCreateMemoryPrompt, onValidateMemoryPrompt } = {}) {
  const nodes = [];
  class Element {
    constructor(tag = "div") {
      this.tagName = tag.toUpperCase(); this.textContent = ""; this.value = "";
      this.dataset = {}; this.style = {}; this.attributes = {}; this.children = []; this.listeners = {};
      this.disabled = false; this.hidden = false; this.isConnected = true; this.scrollTop = 0;
      this.scrollHeight = 0; this.clientHeight = 0;
      nodes.push(this);
    }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    addEventListener(name, callback) { (this.listeners[name] ??= []).push(callback); }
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
  const document = {
    getElementById: id => nodes.find(node => node.id === id),
    createElement: tag => new Element(tag), createDocumentFragment: () => new Element("fragment"),
    querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    body: new Element("body"), documentElement: new Element("html")
  };
  const state = { reads: 0, writes: [] };
  const sandbox = {
    document, URL, structuredClone, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    window: { innerHeight: 1000, innerWidth: 1000, addEventListener() {}, removeEventListener() {} },
    navigator: { clipboard: { writeText(text) { state.writes.push(text); return write ? write(text) : Promise.resolve(); } } },
    fetch() { throw new Error("Panel must not call an external API"); }
  };
  vm.runInNewContext(source, sandbox, { filename: "panel.js" });
  const callbacks = missingCallback ? {} : { onImportCharacterSettings: () => { state.reads++; return read(); } };
  if (onRequestOpen) callbacks.onRequestOpen = onRequestOpen;
  if (onExtractMemory) callbacks.onExtractMemory = onExtractMemory;
  if (onOpenMemoryExtractionSettings) callbacks.onOpenMemoryExtractionSettings = onOpenMemoryExtractionSettings;
  if (onCreateMemoryPrompt) callbacks.onCreateMemoryPrompt = onCreateMemoryPrompt;
  if (onValidateMemoryPrompt) callbacks.onValidateMemoryPrompt = onValidateMemoryPrompt;
  const panel = sandbox.ZetaProbePanel.mount(callbacks, options);
  const action = name => nodes.find(node => node.dataset.characterPromptAction === name);
  const output = () => nodes.find(node => node.name === "screenCharacterPrompt");
  const status = () => nodes.find(node => node.dataset.characterPromptStatus === "true");
  const preview = () => nodes.find(node => node.dataset.characterPromptResult === "true");
  function click(name) { for (const callback of action(name).listeners.click || []) callback({ preventDefault() {} }); }
  return { panel, nodes, state, action, output, status, preview, click };
}

test("memory extraction UI shows readiness and delegates requests without touching the memory draft", async () => {
  let extracts = 0, settings = 0;
  const ui = setup({ onExtractMemory: async () => { extracts++; }, onOpenMemoryExtractionSettings: async () => { settings++; } });
  const action = name => ui.nodes.find(node => node.dataset.memoryExtractionAction === name);
  const status = ui.nodes.find(node => node.dataset.memoryExtractionStatus === "true");
  const draft = ui.nodes.find(node => node.name === "roomMemory"); draft.value = "아직 저장하지 않은 기억";
  assert.equal(action("extract").disabled, true);
  ui.panel.updateExtraction({ enabled: true, canExtract: true, busy: false, status: "완료 신호 대기" });
  assert.equal(action("extract").disabled, false);
  for (const callback of action("extract").listeners.click) callback();
  for (const callback of action("settings").listeners.click) callback();
  await settle(); assert.equal(extracts, 1); assert.equal(settings, 1);
  ui.panel.updateExtraction({ enabled: true, canExtract: false, busy: true, status: "추출 중" });
  assert.equal(action("extract").disabled, true); assert.match(status.textContent, /추출 중/);
  assert.equal(draft.value, "아직 저장하지 않은 기억");
});

const promptResult = () => ({ roomKey: "room-a", text: "역할극 대화 분석 요청\n사용자: 내일 도서관에서 만나자.",
  messageCount: 2, totalMessages: 2, messageChars: 40, memoryCount: 1, sourceSignature: "source-a" });
function promptSetup(options = {}) {
  const ui = setup({ onCreateMemoryPrompt: async () => promptResult(), onValidateMemoryPrompt: async () => true, ...options });
  ui.panel.updateReview({ roomKey: "room-a", memoryRevision: 1, memories: [] });
  ui.panel.updateExtraction({ enabled: false, canExtract: false, canCreatePrompt: true, status: "자동 추출 꺼짐" });
  ui.promptAction = name => ui.nodes.find(node => node.dataset.memoryExtractionAction === name);
  ui.promptClick = name => { for (const click of ui.promptAction(name).listeners.click || []) click(); };
  ui.promptOutput = ui.nodes.find(node => node.name === "memoryExtractionPrompt");
  ui.promptStatus = ui.nodes.find(node => node.dataset.memoryPromptStatus === "true");
  ui.promptPreview = ui.nodes.find(node => node.dataset.memoryPromptPreview === "true");
  return ui;
}

test("everyday character and memory sections precede folded diagnostics and merged connection details", () => {
  const ui = setup(), body = ui.nodes.find(node => node.className === "body");
  assert.deepEqual(Array.from(body.children.filter(node => node.dataset.panelSection).map(node => node.dataset.panelSection)),
    ["connection", "character", "memory", "messages", "actions", "events", "selectors", "report"]);
  for (const name of ["messages", "actions", "events", "selectors", "report"]) {
    const node = ui.nodes.find(node => node.dataset.panelSection === name);
    assert.equal(node.tagName, "DETAILS"); assert.equal(node.open, false);
  }
  const connection = ui.nodes.find(node => node.dataset.panelSection === "connection");
  assert.equal(connection.querySelectorAll("details").length, 1);
  assert.ok(connection.querySelectorAll("button").some(node => node.textContent === "메시지 선택"));
  assert.ok(ui.nodes.some(node => node.textContent.includes("기억 목록의 백업·복원 파일이 아니며")));
  assert.ok(ui.nodes.some(node => node.textContent.includes("항상 보이는 버튼을 선택하면")));
});

test("message observation expands loaded rows without changing snapshot or requesting extra history", async () => {
  const ui = setup(), messages = Array.from({ length: 19 }, (_, n) => ({ key: `message-${n}`, role: "assistant", chars: n + 1, version: 1 }));
  const snapshot = { room: { id: "room-a" }, messages, candidates: { messages: 19 } }, before = JSON.stringify(snapshot);
  ui.panel.update(snapshot);
  const list = ui.nodes.find(node => node.dataset.messageObservationList === "true");
  const range = ui.nodes.find(node => node.dataset.messageRangeAction === "toggle");
  assert.equal(list.children[0].children.length, 8);
  for (const click of range.listeners.click) click(); await settle();
  assert.equal(list.children[0].children.length, 19);
  assert.equal(range.textContent, "최근 8개만 보기");
  for (const click of range.listeners.click) click(); await settle();
  assert.equal(list.children[0].children.length, 8);
  assert.equal(JSON.stringify(snapshot), before);
  assert.equal(ui.state.reads, 0);
});

test("API-disabled prompt preparation previews locally and copies only after a separate validated click", async () => {
  let apiCalls = 0, validations = 0;
  const ui = promptSetup({ onExtractMemory: () => { apiCalls++; }, onValidateMemoryPrompt: async () => { validations++; return true; } });
  const draft = ui.nodes.find(node => node.name === "roomMemory"); draft.value = "저장 전 고정 기억 초안";
  assert.equal(ui.promptAction("extract").disabled, true);
  assert.equal(ui.promptAction("prompt").disabled, false);
  ui.promptClick("prompt"); await settle();
  assert.equal(ui.promptPreview.hidden, false); assert.equal(ui.promptPreview.open, true);
  assert.equal(ui.promptOutput.value, promptResult().text); assert.equal(ui.promptOutput.readOnly, true);
  assert.deepEqual(ui.state.writes, []); assert.equal(apiCalls, 0);
  ui.promptClick("copy-prompt"); await settle();
  assert.deepEqual(ui.state.writes, [promptResult().text]); assert.equal(validations, 2);
  assert.match(ui.promptStatus.textContent, /복사했습니다/);
  assert.equal(draft.value, "저장 전 고정 기억 초안");
});

test("clipboard denial selects the preview for manual copying and never reports automatic success", async () => {
  const ui = promptSetup({ write: async () => { throw new Error("clipboard denied"); } });
  ui.promptClick("prompt"); await settle(); ui.promptClick("copy-prompt"); await settle();
  assert.equal(ui.promptOutput.selected, true);
  assert.match(ui.promptStatus.textContent, /Ctrl\+C/);
  assert.equal(ui.promptStatus.textContent.includes("복사했습니다"), false);
});

test("changed dialogue at copy boundary invalidates the preview without writing clipboard", async () => {
  let valid = true;
  const ui = promptSetup({ onValidateMemoryPrompt: async () => valid });
  ui.promptClick("prompt"); await settle(); valid = false;
  ui.promptClick("copy-prompt"); await settle();
  assert.deepEqual(ui.state.writes, []); assert.equal(ui.promptPreview.hidden, true);
  assert.equal(ui.promptOutput.value, ""); assert.match(ui.promptStatus.textContent, /다시 만들어/);
});

test("room or memory changes discard a late prompt and preserve user memory draft on same-room update", async () => {
  for (const change of [{ roomKey: "room-b", memoryRevision: 1 }, { roomKey: "room-a", memoryRevision: 2 }]) {
    const pending = deferred(), ui = promptSetup({ onCreateMemoryPrompt: () => pending.promise });
    ui.promptClick("prompt"); await settle();
    ui.panel.updateReview({ ...change, memories: [] });
    const draft = ui.nodes.find(node => node.name === "roomMemory"); draft.value = "현재 방에 작성 중인 기억";
    pending.resolve(promptResult()); await settle();
    assert.equal(ui.promptPreview.hidden, true); assert.equal(ui.promptOutput.value, "");
    assert.equal(draft.value, "현재 방에 작성 중인 기억"); assert.deepEqual(ui.state.writes, []);
  }
});

test("malformed or failed prompt generation clears old text and never invents a successful result", async () => {
  let valid = true;
  const ui = promptSetup({ onCreateMemoryPrompt: async () => valid ? promptResult() : { ...promptResult(), text: " " } });
  ui.promptClick("prompt"); await settle(); assert.equal(ui.promptPreview.hidden, false);
  valid = false; ui.promptClick("prompt"); await settle();
  assert.equal(ui.promptPreview.hidden, true); assert.equal(ui.promptOutput.value, "");
  assert.match(ui.promptStatus.textContent, /확인하지 못했습니다/); assert.deepEqual(ui.state.writes, []);
});

test("prompt readiness clears an obsolete loading reason without overwriting a later operation result", async () => {
  const ui = promptSetup({ onCreateMemoryPrompt: async () => { throw new Error("직접 확인할 오류"); } });
  ui.panel.updateExtraction({ enabled: false, canCreatePrompt: false, promptReason: "방의 기억을 불러오는 중입니다." });
  assert.equal(ui.promptStatus.textContent, "방의 기억을 불러오는 중입니다.");
  assert.equal(ui.promptAction("prompt").disabled, true);
  ui.panel.updateExtraction({ enabled: false, canCreatePrompt: true, promptReason: "" });
  assert.equal(ui.promptAction("prompt").disabled, false);
  assert.match(ui.promptStatus.textContent, /API 없이도/);
  ui.promptClick("prompt"); await settle();
  assert.equal(ui.promptStatus.textContent, "직접 확인할 오류");
  ui.panel.updateExtraction({ enabled: false, canCreatePrompt: true, promptReason: "" });
  assert.equal(ui.promptStatus.textContent, "직접 확인할 오류");
});

test("memory count includes Unicode codepoints and inter-item separators", () => {
  const ui = setup();
  ui.panel.updateReview({ roomKey: "room", memoryRevision: 1,
    memories: [{ id: "a", text: "🌸가", pinned: true, origin: "manual", category: "character", reviewStatus: "accepted" },
      { id: "b", text: "약속", pinned: false, origin: "automatic", category: "promise", reviewStatus: "pending" }] });
  const count = ui.nodes.find(node => node.textContent.startsWith("저장된 기억"));
  assert.match(count.textContent, /저장된 기억 2개/); assert.match(count.textContent, /내용 6 \/ 12,000자/);
  assert.match(count.textContent, /검토 대기 1개/);
});

test("the iframe launcher remains hidden after opening, folding and data updates", () => {
  const ui = setup({ options: { initialOpen: false, launcherVisible: false } });
  const launcher = ui.nodes.find(node => node.className === "launcher");
  const shell = ui.nodes.find(node => node.className === "shell");
  assert.equal(launcher.hidden, true);
  assert.equal(shell.hidden, true);
  ui.panel.setOpen(true);
  assert.equal(shell.hidden, false);
  for (const click of ui.nodes.find(node => node.className === "collapse").listeners.click) click();
  ui.panel.update({});
  assert.equal(shell.hidden, true);
  assert.equal(launcher.hidden, true);
  ui.panel.setLauncherVisible(true);
  assert.equal(launcher.hidden, false);
});

test("the same local launcher opens and folds without losing a draft or scroll position", () => {
  const ui = setup({ options: { initialOpen: false } });
  const launcher = ui.nodes.find(node => node.className === "launcher");
  const shell = ui.nodes.find(node => node.className === "shell");
  const draft = ui.nodes.find(node => node.name === "roomMemory");
  draft.value = "아직 저장하지 않은 기억 초안";
  shell.scrollTop = 240;
  const click = () => { for (const listener of launcher.listeners.click) listener(); };
  click(); assert.equal(ui.panel.isOpen(), true); assert.equal(launcher.hidden, false);
  assert.equal(launcher.getAttribute("aria-expanded"), "true");
  click(); assert.equal(ui.panel.isOpen(), false); assert.equal(launcher.hidden, false);
  assert.equal(launcher.getAttribute("aria-expanded"), "false");
  click(); assert.equal(ui.panel.isOpen(), true);
  assert.equal(draft.value, "아직 저장하지 않은 기억 초안");
  assert.equal(shell.scrollTop, 240);
});

test("an external launcher delegates opening without also opening its own empty panel", async () => {
  let opens = 0;
  const ui = setup({ options: { initialOpen: false }, onRequestOpen: async () => { opens++; } });
  const launcher = ui.nodes.find(node => node.className === "launcher");
  for (const click of launcher.listeners.click) click();
  await settle();
  assert.equal(opens, 1);
  assert.equal(ui.panel.isOpen(), false);
  assert.equal(launcher.hidden, false);
  assert.equal(launcher.getAttribute("aria-expanded"), null);
});

test("panel imports settings into the generation screen without copying or changing diagnostic data", async () => {
  const ui = setup();
  const snapshot = { room: { id: "room" }, frame: { isTop: true } };
  const before = JSON.stringify(snapshot);
  ui.panel.update(snapshot);
  assert.equal(ui.action("import").textContent, "설정 정보 불러오기");
  ui.click("import"); await settle();
  assert.equal(ui.state.reads, 1);
  assert.deepEqual(ui.state.writes, []);
  assert.match(ui.status().textContent, /새 프롬프트·이미지 생성 화면으로 전달했습니다/);
  assert.match(ui.status().textContent, /만들 캐릭터/);
  assert.equal(ui.output(), undefined);
  assert.equal(ui.action("copy"), undefined);
  assert.equal(JSON.stringify(snapshot), before);
});

test("pending imports block duplicate requests and hold the lock across page invalidation", async () => {
  const pending = deferred();
  const ui = setup({ read: () => pending.promise });
  ui.click("import"); ui.click("import"); await settle();
  assert.equal(ui.state.reads, 1);
  assert.equal(ui.action("import").disabled, true);
  ui.panel.clearCharacterPrompt("페이지가 바뀌었습니다.");
  ui.click("import");
  assert.equal(ui.state.reads, 1);
  pending.resolve({ opened: true }); await settle();
  assert.equal(ui.status().textContent, "페이지가 바뀌었습니다.");
  assert.equal(ui.action("import").disabled, false);
  assert.deepEqual(ui.state.writes, []);
});

test("failed or malformed imports never report that a generation screen opened", async () => {
  for (const read of [async () => null, async () => ({ opened: false }), async () => { throw new Error("프로필을 다시 열어 주세요."); }]) {
    const ui = setup({ read });
    ui.click("import"); await settle();
    assert.equal(ui.status().textContent.includes("전달했습니다"), false);
    assert.equal(ui.action("import").disabled, false);
    assert.deepEqual(ui.state.writes, []);
  }
});

test("safe error text is displayed literally and a retry can succeed", async () => {
  let failing = true;
  const ui = setup({ read: async () => {
    if (failing) throw new Error("<b>설정집</b>을 확인해 주세요.");
    return { opened: true };
  } });
  ui.click("import"); await settle();
  assert.equal(ui.status().textContent, "<b>설정집</b>을 확인해 주세요.");
  failing = false;
  ui.click("import"); await settle();
  assert.match(ui.status().textContent, /전달했습니다/);
  assert.equal(ui.state.reads, 2);
});

test("missing callback disables import and destroying a panel ignores late completion", async () => {
  const missing = setup({ missingCallback: true });
  assert.equal(missing.action("import").disabled, true);
  const pending = deferred();
  const ui = setup({ read: () => pending.promise });
  ui.click("import"); await settle();
  const message = ui.status().textContent;
  ui.panel.destroy(); pending.resolve({ opened: true }); await settle();
  assert.equal(ui.status().textContent, message);
  assert.deepEqual(ui.state.writes, []);
});
