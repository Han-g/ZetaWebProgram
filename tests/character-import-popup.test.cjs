"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../extension/popup.js"), "utf8");
const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)); };
function setup({ send = async () => ({ ok: true, opened: true }), panelReply = { ok: true } } = {}) {
  const elements = Object.fromEntries(["import-character", "image-settings", "open", "status"].map(id => [id, {
    disabled: false, textContent: "", listeners: {}, addEventListener(type, callback) { this.listeners[type] = callback; }
  }]));
  const state = { messages: [], options: 0, tabs: [] };
  vm.runInNewContext(source, {
    document: { getElementById: id => elements[id] },
    chrome: {
      runtime: { async sendMessage(message) { state.messages.push(structuredClone(message)); return send(message); },
        async openOptionsPage() { state.options++; } },
      tabs: { async query() { return [{ id: 12 }]; }, async sendMessage(tabId, message, options) {
        state.tabs.push({ tabId, message, options }); return panelReply;
      } }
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

test("popup opens the character panel only in the outer frame and reports connection failures", async () => {
  const ui = setup(); ui.click("open"); await settle();
  assert.equal(ui.state.tabs.length, 1);
  assert.equal(ui.state.tabs[0].options.frameId, 0);
  assert.equal(ui.state.tabs[0].message.type, "ZETA_CHARACTER_PANEL_OPEN");
  assert.match(ui.elements.status.textContent, /패널을 열었습니다/);
  const failed = setup({ panelReply: { ok: false, error: "채팅 연결 실패" } });
  failed.click("open"); await settle();
  assert.equal(failed.elements.status.textContent, "채팅 연결 실패");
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
  assert.equal(ui.state.options, 0);
  assert.deepEqual(ui.state.messages, [{ type: "ZETA_IMAGE_SETTINGS_OPEN" }]);
  assert.deepEqual(ui.state.tabs, []);
  assert.match(ui.elements.status.textContent, /프롬프트·이미지 생성 화면/);
  assert.match(ui.elements.status.textContent, /빈 화면/);
});

test("failed direct open returns a retryable error and never falsely reports success", async () => {
  for (const send of [async () => ({ ok: false }), async () => ({ ok: true }), async () => { throw new Error("private failure"); }]) {
    const ui = setup({ send }); ui.click("image-settings"); await settle();
    assert.match(ui.elements.status.textContent, /열지 못했습니다/);
    assert.equal(ui.elements.status.textContent.includes("private"), false);
    assert.equal(ui.elements["image-settings"].disabled, false);
  }
});

test("popup transport and unknown failures do not mislabel the profile or request a page refresh", async () => {
  const unknown = setup({ send: async () => ({ ok: true }) });
  unknown.click("import-character"); await settle();
  assert.match(unknown.elements.status.textContent, /캐릭터 설정 패널/);
  const disconnected = setup({ send: async () => { throw new Error("private transport error"); } });
  disconnected.click("import-character"); await settle();
  assert.match(disconnected.elements.status.textContent, /팝업을 닫았다가/);
  for (const ui of [unknown, disconnected]) assert.equal(/펼친|새로고침|private/.test(ui.elements.status.textContent), false);
});
