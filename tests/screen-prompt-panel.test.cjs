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
function setup({ read = async () => ({ opened: true }), write, missingCallback = false } = {}) {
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
  const panel = sandbox.ZetaProbePanel.mount(callbacks);
  const action = name => nodes.find(node => node.dataset.characterPromptAction === name);
  const output = () => nodes.find(node => node.name === "screenCharacterPrompt");
  const status = () => nodes.find(node => node.dataset.characterPromptStatus === "true");
  const preview = () => nodes.find(node => node.dataset.characterPromptResult === "true");
  function click(name) { for (const callback of action(name).listeners.click || []) callback({ preventDefault() {} }); }
  return { panel, nodes, state, action, output, status, preview, click };
}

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
