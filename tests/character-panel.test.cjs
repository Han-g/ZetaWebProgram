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

test("busy collection prevents duplicate actions but preserves minimize and later completion status", async () => {
  let resolve, imports = 0, options = 0;
  const f = fixture({ onImport() { imports++; return new Promise(done => { resolve = done; }); }, onOpenOptions() { options++; } });
  const button = f.byText("설정 정보 불러오기"), open = f.byText("프롬프트·이미지 생성 열기");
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
  await f.byText("설정 정보 불러오기").events.click();
  assert.equal(f.status.textContent, error);
  assert.equal(f.status.innerHTML, undefined);
  assert.equal(f.byText("프롬프트·이미지 생성 열기").disabled, true);
  let finish;
  const late = fixture({ onImport: () => new Promise(resolve => { finish = resolve; }) });
  const pending = late.byText("설정 정보 불러오기").events.click();
  const original = late.status.textContent;
  late.panel.destroy(); finish("late result"); await pending;
  assert.equal(late.host.removed, true);
  assert.equal(late.status.textContent, original);
});
