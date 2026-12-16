"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Panel = require("../extension/src/character-panel.js");
function fixture(callbacks = {}) {
  const nodes = [];
  function node(tag) {
    const result = { tag, children: [], dataset: {}, style: {}, attributes: {}, events: {}, textContent: "", removed: false,
      append(...children) { this.children.push(...children); },
      attachShadow() { this.shadowRoot = node("shadow"); return this.shadowRoot; },
      setAttribute(key, value) { this.attributes[key] = value; },
      addEventListener(name, listener) { this.events[name] = listener; },
      remove() { this.removed = true; }
    };
    if (tag === "dialog") Object.assign(result, {
      isConnected: true, showModal() { this.open = true; }, close() { this.open = false; this.events.close(); }
    });
    nodes.push(result); return result;
  }
  const doc = { createElement: node, body: node("body"), getElementById(id) { return nodes.find(item => item.id === id && !item.removed); } };
  const panel = Panel.mount(callbacks, { doc });
  return { panel, nodes, byText: text => nodes.find(item => item.textContent === text),
    card: nodes.find(item => item.className === "card"), status: nodes.find(item => item.className === "status"),
    host: nodes.find(item => item.id === "zeta-character-setup-root") };
}

test("one outside launcher toggles the compact panel while close affects only its card", () => {
  const f = fixture({ onImport() {}, onOpenOptions() {} }), launcher = f.byText("캐릭터 설정");
  assert.equal(f.panel.isOpen(), false);
  assert.equal(f.card.hidden, true);
  launcher.events.click();
  assert.equal(f.card.hidden, false);
  assert.equal(launcher.attributes["aria-expanded"], "true");
  launcher.events.click();
  assert.equal(f.card.hidden, true);
  f.panel.setOpen(true);
  f.byText("접기").events.click();
  assert.equal(f.panel.isOpen(), false);
  assert.equal(f.host.removed, false);
  assert.equal(f.nodes.filter(item => item.className === "launcher").length, 1);
  assert.deepEqual(f.nodes.filter(item => item.dataset.characterAction).map(item => item.dataset.characterAction), ["import", "options"]);
});

test("the new-room dialog defaults to skip and only trusts an explicit, timely user click", async () => {
  for (const action of ["accept", "skip", "esc", "closed", "destroy", "expired", "revoked"]) {
    const f = fixture();
    const pending = f.panel.confirmNewChat({ isCurrent: () => true });
    const box = f.nodes.find(node => node.tag === "dialog");
    assert.equal(box.open, true);
    assert.equal(f.byText("건너뛰기").autofocus, true);
    assert.ok(f.nodes.some(n => n.textContent.includes("20초")));
    const approve = f.byText("불러오기").events.click;
    approve({ isTrusted: false });
    assert.equal(box.open, true);
    if (action === "skip") f.byText("건너뛰기").events.click();
    if (action === "esc") box.events.cancel({ preventDefault() {} });
    if (action === "closed") box.close();
    if (action === "destroy") f.panel.destroy();
    if (action === "revoked") box.isConnected = false;
    const now = Date.now;
    try {
      if (action === "expired") Date.now = () => now() + 21000;
      approve({ isTrusted: true });
    } finally { Date.now = now; }
    assert.equal(await pending, action === "accept");
    assert.equal(box.removed, true);
    assert.equal(box.open, false);
  }
});

test("the new-room dialog closes without a click on timeout or loss of access", async () => {
  const now = Date.now;
  for (const expired of [true, false]) {
    const f = fixture();
    let allowed = true;
    try {
      const pending = f.panel.confirmNewChat({ isCurrent: () => allowed });
      if (expired) Date.now = () => now() + 21000;
      else allowed = false;
      assert.equal(await pending, false);
      assert.equal(f.nodes.find(node => node.tag === "dialog").removed, true);
    } finally { Date.now = now; f.panel.destroy(); }
  }
});

test("busy collection prevents duplicate actions but preserves minimize and later completion status", async () => {
  let resolve, imports = 0, options = 0;
  const f = fixture({ onImport() { imports++; return new Promise(done => { resolve = done; }); }, onOpenOptions() { options++; } });
  const button = f.byText("설정 불러오기"), open = f.byText("캐릭터 작업 열기");
  f.panel.setOpen(true);
  const pending = button.events.click();
  assert.equal(button.disabled, true);
  assert.equal(open.disabled, true);
  await button.events.click(); await open.events.click();
  assert.equal(imports, 1); assert.equal(options, 0);
  f.byText("캐릭터 설정").events.click();
  assert.equal(f.card.hidden, true);
  resolve("설정 전달 완료"); await pending;
  assert.equal(f.status.textContent, "설정 전달 완료");
  assert.equal(button.disabled, false);
  await open.events.click();
  assert.equal(options, 1);
});

test("errors remain literal text and a destroyed panel ignores late completion", async () => {
  const error = "<img src=x onerror=alert(1)>";
  const f = fixture({ onImport() { throw new Error(error); } });
  await f.byText("설정 불러오기").events.click();
  assert.equal(f.status.textContent, error);
  assert.equal(f.status.innerHTML, undefined);
  assert.equal(f.byText("캐릭터 작업 열기").disabled, true);
  let finish;
  const late = fixture({ onImport: () => new Promise(resolve => { finish = resolve; }) });
  const pending = late.byText("설정 불러오기").events.click();
  const original = late.status.textContent;
  late.panel.destroy(); finish("late result"); await pending;
  assert.equal(late.host.removed, true);
  assert.equal(late.status.textContent, original);
});
