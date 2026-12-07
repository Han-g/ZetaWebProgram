"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../extension/src/panel.js"), "utf8");
const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function setup(callbacks = {}) {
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
  const sandbox = { document, URL, structuredClone, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    window: { innerHeight: 1000, innerWidth: 1000, addEventListener() {}, removeEventListener() {} },
    fetch() { throw new Error("The panel must not access providers or history endpoints"); } };
  vm.runInNewContext(source, sandbox, { filename: "panel.js" });
  const panel = sandbox.ZetaProbePanel.mount(callbacks);
  const action = name => nodes.find(node => node.dataset.historyAction === name);
  const field = name => nodes.find(node => node.name === name);
  const dispatch = (node, name) => { for (const cb of node.listeners[name] || []) cb({ preventDefault() {} }); };
  return { panel, nodes, action, field, dispatch, click: name => dispatch(action(name), "click"),
    status: nodes.find(node => node.dataset.historyStatus), scope: nodes.find(node => node.dataset.historyScope),
    completeness: nodes.find(node => node.dataset.historyCompleteness),
    extractionHint: nodes.find(node => node.dataset.historyExtractionHint),
    confirmArea: nodes.find(node => node.dataset.historyConfirmArea) };
}
const pinned = { id: "pinned", text: "고정된 약속", pinned: true, revision: 1, category: "promise", reviewStatus: "accepted", origin: "manual", source: null };
const review = (extra = {}) => ({ roomKey: "room-a", memoryRevision: 1, memories: [pinned], memoryLoading: false, ...extra });
const view = (extra = {}) => ({ roomKey: "room-a", phase: "ready", messageCount: 40, duplicateCount: 8, chunkCount: 4,
  complete: false, reason: "상단에 도달했지만 시작 표시는 확인되지 않음", completedChunks: 0, addedMemories: 0, skippedChunks: 0,
  canExport: true, canExtract: false, canConfirmBeginning: true, extractionReason: "", status: "수집한 범위를 확인하세요.", ...extra });
function ready(callbacks = {}) {
  const ui = setup({ onHistoryCollect: async () => view(), onHistoryCancel: async () => view({ phase: "cancelled" }),
    onHistoryExport: async () => ({ state: "complete", filename: "reports/history.json" }),
    onHistoryExtract: async () => view({ complete: true, canExtract: true, completedChunks: 4, addedMemories: 3, skippedChunks: 1 }),
    onHistoryConfirmBeginning: async () => view({ complete: true, canConfirmBeginning: false, canExtract: true, reason: "사용자가 처음 도달을 확인함" }), ...callbacks });
  ui.panel.updateReview(review()); return ui;
}

test("history controls remain optional and collection does not require an API or stable last answer", async () => {
  let calls = 0; const ui = ready({ onHistoryCollect: async () => { calls++; return view(); } });
  assert.equal(ui.nodes.find(node => node.dataset.historySection).open, false);
  ui.panel.updateExtraction({ enabled: false, canExtract: false, canCreatePrompt: false });
  assert.equal(ui.action("collect").disabled, false); assert.equal(ui.action("extract").disabled, true);
  assert.equal(calls, 0); ui.click("collect"); await settle(); assert.equal(calls, 1);
  assert.equal(ui.action("export").disabled, false); assert.equal(ui.action("extract").disabled, true);
  assert.match(ui.action("export").textContent, /부분 원문/);
  assert.match(ui.completeness.textContent, /전체 수집 미확정/);
  const noCallbacks = setup(); noCallbacks.panel.updateReview(review()); noCallbacks.panel.updateHistory(view());
  for (const name of ["collect", "cancel", "export", "extract", "confirm"]) assert.equal(noCallbacks.action(name).disabled, true);
});

test("collect and extraction are separate explicit actions with a visible API request bound", async () => {
  let extracts = 0; const ui = ready({ onHistoryExtract: async () => { extracts++; return view({ complete: true, completedChunks: 4, addedMemories: 2 }); } });
  ui.click("collect"); await settle(); assert.equal(extracts, 0);
  assert.match(ui.action("extract").textContent, /API 최대 4회/);
  ui.click("extract"); await settle(); assert.equal(extracts, 0);
  ui.panel.updateHistory(view({ complete: true, canExtract: true, canConfirmBeginning: false, extractionReason: "선택한 Gemini 모델에 전송합니다." }));
  assert.match(ui.extractionHint.textContent, /Gemini/); assert.equal(extracts, 0);
  ui.click("extract"); ui.click("extract"); await settle(); assert.equal(extracts, 1);
  assert.match(ui.scope.textContent, /처리 4구간.*검토 대기 추가 2개/);
});

test("first-message confirmation requires the explicit checkbox and backend eligibility", async () => {
  let confirms = 0; const ui = ready({ onHistoryConfirmBeginning: async () => { confirms++; return view({ complete: true, canConfirmBeginning: false, canExtract: true, reason: "사용자가 처음 도달을 확인함" }); } });
  ui.panel.updateHistory(view()); assert.equal(ui.confirmArea.hidden, false);
  ui.click("confirm"); await settle(); assert.equal(confirms, 0);
  ui.field("historyBeginningConfirmed").checked = true; ui.dispatch(ui.field("historyBeginningConfirmed"), "change");
  assert.equal(ui.action("confirm").disabled, false); ui.click("confirm"); await settle(); assert.equal(confirms, 1);
  assert.match(ui.completeness.textContent, /사용자가 처음 도달/); assert.equal(ui.action("extract").disabled, false);
  ui.panel.updateHistory(view({ canConfirmBeginning: false, reason: "중간 연결 누락" }));
  ui.field("historyBeginningConfirmed").checked = true; ui.dispatch(ui.field("historyBeginningConfirmed"), "change");
  ui.click("confirm"); await settle(); assert.equal(confirms, 1); assert.equal(ui.action("extract").disabled, true);
});

test("collection progress stays visible, duplicate clicks serialize, and cancel stays available", async () => {
  const pending = deferred(), cancel = deferred(); let collects = 0, cancels = 0;
  const ui = ready({ onHistoryCollect: () => { collects++; return pending.promise; }, onHistoryCancel: () => { cancels++; return cancel.promise; } });
  ui.click("collect"); ui.click("collect"); await settle(); assert.equal(collects, 1);
  ui.panel.updateHistory(view({ phase: "collecting", messageCount: 100, duplicateCount: 12 }));
  assert.match(ui.scope.textContent, /수집 100개.*중복 관측 제외 12회/);
  assert.equal(ui.action("cancel").disabled, false); assert.equal(ui.action("export").disabled, true);
  ui.click("cancel"); ui.click("cancel"); await settle(); assert.equal(cancels, 1);
  cancel.resolve(view({ phase: "cancelled", messageCount: 100, canConfirmBeginning: false, status: "수집 중지" }));
  pending.resolve(view({ phase: "cancelled", messageCount: 100, canConfirmBeginning: false, status: "수집 중지" }));
  await settle(); assert.match(ui.status.textContent, /수집 중지/); assert.equal(ui.action("export").disabled, false);
});

test("same-room memory writes preserve history, pinned metadata and an unsaved memory draft", () => {
  const ui = ready(); ui.panel.updateHistory(view({ complete: true, canExtract: true, completedChunks: 2, addedMemories: 3 }));
  ui.field("roomMemory").value = "작성 중인 기억 초안"; ui.dispatch(ui.field("roomMemory"), "input");
  const before = JSON.stringify(pinned);
  ui.panel.updateReview(review({ memoryRevision: 2, memories: [pinned, { ...pinned, id: "new-pending", pinned: false, reviewStatus: "pending" }] }));
  assert.match(ui.scope.textContent, /수집 40개.*처리 2구간/); assert.equal(ui.action("export").disabled, false);
  assert.equal(ui.field("roomMemory").value, "작성 중인 기억 초안"); assert.equal(JSON.stringify(pinned), before);
});

test("a late collection result cannot revive a cancelled collection", async () => {
  const pending = deferred();
  const ui = ready({ onHistoryCollect: () => pending.promise,
    onHistoryCancel: async () => view({ phase: "cancelled", status: "수집 중지", canConfirmBeginning: false }) });
  ui.click("collect"); await settle(); ui.click("cancel"); await settle();
  pending.resolve(view({ phase: "ready", complete: true, canExtract: true, status: "늦은 전체 수집 성공" }));
  await settle(); assert.equal(ui.status.textContent, "수집 중지"); assert.equal(ui.action("extract").disabled, true);
});

test("room transitions and A-to-B-to-A navigation discard old results and confirmation", async () => {
  const pending = deferred(), ui = ready({ onHistoryCollect: () => pending.promise });
  ui.panel.updateHistory(view()); ui.field("historyBeginningConfirmed").checked = true;
  ui.click("collect"); await settle(); ui.panel.updateReview(review({ roomKey: "room-b" }));
  assert.equal(ui.field("historyBeginningConfirmed").checked, false);
  assert.equal(ui.panel.updateHistory(view({ status: "외부 방의 늦은 상태" })), false);
  ui.panel.updateReview(review()); pending.resolve(view({ complete: true, canExtract: true, status: "잘못된 이전 완료" }));
  await settle(); assert.doesNotMatch(ui.status.textContent, /잘못된 이전 완료/);
  assert.match(ui.scope.textContent, /수집 0개/); assert.equal(ui.action("export").disabled, true);
});

test("raw exports are explicit and distinguish initiation, completion and failure", async () => {
  let exports = 0; const ui = ready({ onHistoryExport: async () => { exports++; return { state: "in_progress", filename: "partial.json" }; } });
  ui.panel.updateHistory(view()); assert.equal(exports, 0);
  ui.click("export"); await settle(); assert.equal(exports, 1);
  assert.match(ui.status.textContent, /파일 저장 시작.*partial.json/); assert.doesNotMatch(ui.status.textContent, /파일 저장 완료/);
  const failure = ready({ onHistoryExport: async () => ({ state: "interrupted" }) }); failure.panel.updateHistory(view());
  failure.click("export"); await settle(); assert.match(failure.status.textContent, /저장이 중단/);
  assert.equal(failure.action("export").disabled, false);
});

test("literal error text never enables extraction and destruction ignores late completion", async () => {
  const ui = ready({ onHistoryCollect: async () => { throw new Error("<script>수집 실패</script>"); } });
  ui.click("collect"); await settle(); assert.equal(ui.status.textContent, "<script>수집 실패</script>");
  assert.equal(ui.action("extract").disabled, true); assert.equal(ui.action("collect").disabled, false);
  const pending = deferred(), gone = ready({ onHistoryCollect: () => pending.promise });
  gone.click("collect"); await settle(); const before = gone.status.textContent; gone.panel.destroy();
  pending.resolve(view({ complete: true, canExtract: true, status: "늦은 완료" })); await settle();
  assert.equal(gone.status.textContent, before); assert.equal(gone.panel.updateHistory(view()), false);
});

test("a backend view cannot bypass incomplete or missing-key extraction protection", async () => {
  let calls = 0; const ui = ready({ onHistoryExtract: async () => { calls++; } });
  ui.panel.updateHistory(view({ canExtract: true, complete: false })); ui.click("extract"); await settle(); assert.equal(calls, 0);
  ui.panel.updateHistory(view({ complete: true, canExtract: false, extractionReason: "API 키가 필요합니다. 원문 JSON을 외부 AI에 직접 첨부할 수 있습니다." }));
  ui.click("extract"); await settle(); assert.equal(calls, 0); assert.equal(ui.action("export").disabled, false);
  assert.match(ui.extractionHint.textContent, /API 키/);
});

test("an unready source disables collection even when room memory has finished loading", async () => {
  let collects = 0; const ui = ready({ onHistoryCollect: async () => { collects++; return view(); } });
  ui.panel.updateHistory(view({ canCollect: false, reason: "생성 또는 편집 중" }));
  assert.equal(ui.action("collect").disabled, true); ui.click("collect"); await settle(); assert.equal(collects, 0);
  ui.panel.updateHistory(view({ canCollect: true })); ui.click("collect"); await settle(); assert.equal(collects, 1);
});
