"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../extension/popup.js"), "utf8");
const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)); };
function setup({ send = async () => ({ ok: true, opened: true }) } = {}) {
  const elements = Object.fromEntries(["import-character", "image-settings", "open", "status"].map(id => [id, {
    disabled: false, textContent: "", listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback; }
  }]));
  const state = { messages: [], options: 0, tabs: [] };
  vm.runInNewContext(source, {
    document: { getElementById: id => elements[id] },
    chrome: {
      runtime: { async sendMessage(message) { state.messages.push(structuredClone(message)); return send(message); },
        async openOptionsPage() { state.options++; } },
      tabs: { async query() { return [{ id: 12 }]; }, async sendMessage(tabId, message) { state.tabs.push({ tabId, message }); } }
    },
    navigator: { clipboard: { writeText() { throw new Error("Import must not copy"); } } },
    fetch() { throw new Error("Popup must not call image APIs"); }
  });
  return { elements, state, click(id) { elements[id].listeners.click(); } };
}
test("popup delegates import to the worker with no raw source or clipboard payload", async () => {
  const ui = setup();
  ui.click("import-character"); await settle();
  assert.deepEqual(ui.state.messages, [{ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }]);
  assert.equal(ui.state.options, 0);
  assert.match(ui.elements.status.textContent, /만들 캐릭터/);
  assert.equal(ui.elements["import-character"].disabled, false);
});
test("popup serializes import and prevents other navigation while it is pending", async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const ui = setup({ send: () => pending });
  ui.click("import-character"); ui.click("import-character"); ui.click("image-settings"); ui.click("open");
  assert.equal(ui.state.messages.length, 1);
  assert.equal(ui.state.options, 0);
  assert.equal(ui.state.tabs.length, 0);
  for (const id of ["import-character", "image-settings", "open"]) assert.equal(ui.elements[id].disabled, true);
  finish({ ok: true, opened: true }); await settle();
  for (const id of ["import-character", "image-settings", "open"]) assert.equal(ui.elements[id].disabled, false);
});
test("popup reports import rejection and transport errors without false success", async () => {
  for (const send of [async () => ({ ok: false, error: "공개 프로필을 열어 주세요." }),
    async () => ({ ok: true }), async () => { throw new Error("disconnected"); }]) {
    const ui = setup({ send }); ui.click("import-character"); await settle();
    assert.equal(ui.elements.status.textContent.includes("전달했습니다"), false);
    assert.equal(ui.elements["import-character"].disabled, false);
  }
});
test("opening an empty generation screen remains independent from importing a profile", async () => {
  const ui = setup(); ui.click("image-settings"); await settle();
  assert.equal(ui.state.options, 1);
  assert.equal(ui.state.messages.length, 0);
  assert.match(ui.elements.status.textContent, /프롬프트·이미지 생성 화면/);
});
