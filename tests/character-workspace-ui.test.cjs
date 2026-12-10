"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const script = fs.readFileSync(path.join(__dirname, "../extension/src/character-workspace-ui.js"), "utf8");
const names = ["source", "character", "image", "profile"];

class TestEvent {
  constructor(type, options = {}) { this.type = type; Object.assign(this, options); this.defaultPrevented = false; }
  preventDefault() { this.defaultPrevented = true; }
}
class Element {
  constructor(document, { tagName = "DIV", dataset = {}, parentElement = null } = {}) {
    this.document = document; this.tagName = tagName; this.dataset = dataset; this.parentElement = parentElement;
    this.hidden = false; this.open = false; this.value = ""; this.tabIndex = 0;
    this.listeners = {}; this.attributes = {}; this.scrollCalls = [];
    this.classes = new Set();
    this.classList = { toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name) };
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  querySelector(selector) {
    if (selector === "summary") return this.summary || null;
    throw new Error(`Unexpected selector: ${selector}`);
  }
  querySelectorAll(selector) {
    if (selector === "a") return this.anchors || [];
    throw new Error(`Unexpected selector: ${selector}`);
  }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  dispatchEvent(event) {
    event.target ||= this;
    for (const listener of this.listeners[event.type] || []) listener(event);
    return !event.defaultPrevented;
  }
  focus(options) { this.document.activeElement = this; this.focusOptions = options; }
  scrollIntoView(options) { this.scrollCalls.push(options); }
  closest(selector) {
    if (selector !== "[data-workspace-panel]") throw new Error(`Unexpected selector: ${selector}`);
    for (let node = this; node; node = node.parentElement) if (node.dataset.workspacePanel) return node;
    return null;
  }
}

function setup({ mode = "prompt", missingTab = false, optionalControls = true, summary = false } = {}) {
  const listeners = {}, elements = {}, panels = [], next = [], settingsLinks = [], observers = [];
  const document = {
    activeElement: null,
    getElementById(id) { return elements[id] || null; },
    querySelectorAll(selector) {
      if (selector === "[data-workspace-panel]") return panels;
      if (selector === "[data-workspace-open]") return next;
      if (selector === 'a[href="#character-api-setup"]') return settingsLinks;
      throw new Error(`Unexpected selector: ${selector}`);
    },
    addEventListener(type, listener, capture) { (listeners[type] ??= []).push({ listener, capture }); }
  };
  for (const name of names) {
    if (missingTab && name === "profile") continue;
    elements[`workspace-tab-${name}`] = new Element(document, { tagName: "BUTTON" });
    panels.push(new Element(document, { dataset: { workspacePanel: name } }));
  }
  // Image prompts and API controls can live in distinct wrappers of one tab.
  panels.push(new Element(document, { dataset: { workspacePanel: "image" } }));
  elements["workflow-mode"] = new Element(document, { tagName: "SELECT" });
  elements["workflow-mode"].value = mode;
  for (const id of ["workflow-status", "recommend-design-api", "apply-design-candidate"]) elements[id] = new Element(document);
  if (summary) {
    for (const id of ["workspace-source-summary", "character-import-sources", "profile-image-choice", "prompt-episode", "prompt-concept", "prompt-worldbook", "prompt-character"]) {
      elements[id] = new Element(document);
    }
    elements["profile-image-choice"].options = [];
  }
  if (optionalControls) {
    elements["workspace-settings"] = new Element(document, { tagName: "BUTTON" });
    elements["character-api-setup"] = new Element(document, { tagName: "DETAILS" });
    elements["character-api-setup"].summary = new Element(document, { tagName: "SUMMARY" });
    settingsLinks.push(new Element(document, { tagName: "A" }));
    next.push(new Element(document, { tagName: "BUTTON", dataset: { workspaceOpen: "character" } }));
  }
  const detail = new Element(document, { tagName: "DETAILS", parentElement: panels.find(p => p.dataset.workspacePanel === "character") });
  const field = new Element(document, { tagName: "TEXTAREA", parentElement: detail });
  field.value = "이름: 서린\nAI 결과와 직접 편집한 캐릭터 설정";
  field.selectionStart = 4; field.selectionEnd = 6;
  const context = { document, Event: TestEvent, URL,
    MutationObserver: class {
      constructor(callback) { this.callback = callback; this.targets = []; observers.push(this); }
      observe(node, options) { this.targets.push({ node, options }); }
    }, fetch() { throw new Error("Navigation must not call an API"); },
    chrome: { storage: { local: { set() { throw new Error("Navigation must not change persisted drafts"); } } } } };
  vm.runInNewContext(script, context, { filename: "character-workspace-ui.js" });
  const api = context.ZetaCharacterWorkspaceUI;
  return {
    api, document, elements, panels, field, detail, next, listeners, settingsLinks, observers,
    workflow: elements["workflow-mode"],
    tab(name) { return elements[`workspace-tab-${name}`]; },
    fire(element, type, data) { const event = new TestEvent(type, data); element.dispatchEvent(event); return event; },
    invalid(target) { for (const { listener } of listeners.invalid || []) listener({ target }); },
    connectLegacy(reject = false) {
      elements["workflow-mode"].addEventListener("change", () => {
        if (reject) elements["workflow-mode"].value = "image";
        api.syncWorkflow(elements["workflow-mode"].value);
      });
    }
  };
}

function assertActive(h, name) {
  for (const candidate of names) {
    assert.equal(h.tab(candidate).attributes["aria-selected"], String(candidate === name));
    assert.equal(h.tab(candidate).tabIndex, candidate === name ? 0 : -1);
  }
  for (const panel of h.panels) assert.equal(panel.hidden, panel.dataset.workspacePanel !== name);
}

test("starts on source without focusing or changing the execution mode", () => {
  const h = setup();
  assertActive(h, "source");
  assert.equal(h.workflow.value, "prompt");
  assert.equal(h.document.activeElement, null);
  assert.equal(h.elements["character-api-setup"].scrollCalls.length, 0);
});

test("all tab wrappers switch together while mounted input values and selection survive", () => {
  const h = setup(), originalParent = h.field.parentElement, originalValue = h.field.value;
  for (const name of ["character", "image", "profile", "source", "character"]) {
    h.fire(h.tab(name), "click");
    assertActive(h, name);
  }
  assert.equal(h.field.value, originalValue);
  assert.equal(h.field.parentElement, originalParent);
  assert.equal(h.field.selectionStart, 4);
  assert.equal(h.field.selectionEnd, 6);
});

test("image execution restored initially or later opens image without stealing focus", () => {
  const restored = setup({ mode: "image" });
  assertActive(restored, "image");
  const h = setup();
  h.api.open("character", { focus: true });
  h.workflow.value = "image";
  h.api.syncWorkflow("image");
  assertActive(h, "image");
  assert.equal(h.document.activeElement, h.tab("character"));
});

test("switching to external prompt mode retains image tab", () => {
  const h = setup({ mode: "image" });
  h.workflow.value = "prompt";
  h.api.syncWorkflow("prompt");
  assertActive(h, "image");
});

test("leaving API image mode lets legacy controller switch before rendering destination", () => {
  const h = setup({ mode: "image" });
  let changes = 0;
  h.workflow.addEventListener("change", event => {
    changes++;
    assert.equal(event.bubbles, true);
    assertActive(h, "image");
    assert.equal(h.workflow.value, "prompt");
  });
  h.connectLegacy();
  assert.equal(h.api.open("profile"), true);
  assertActive(h, "profile");
  assert.equal(changes, 1);
  h.api.open("source");
  assert.equal(changes, 1);
});

test("rejected legacy mode changes keep the image panel and focus its tab", () => {
  const h = setup({ mode: "image" });
  h.connectLegacy(true);
  assert.equal(h.api.open("character", { focus: true }), false);
  assert.equal(h.workflow.value, "image");
  assertActive(h, "image");
  assert.equal(h.document.activeElement, h.tab("image"));
});

test("arrow keys wrap and Home/End support one roving tab stop", () => {
  const h = setup();
  for (const [from, key, target] of [["source", "ArrowLeft", "profile"], ["profile", "ArrowRight", "source"],
    ["source", "ArrowDown", "character"], ["character", "ArrowUp", "source"],
    ["source", "End", "profile"], ["profile", "Home", "source"]]) {
    const event = h.fire(h.tab(from), "keydown", { key });
    assert.equal(event.defaultPrevented, true);
    assertActive(h, target);
    assert.equal(h.document.activeElement, h.tab(target));
    assert.equal(h.tab(target).focusOptions.preventScroll, true);
  }
  assert.equal(h.fire(h.tab("source"), "keydown", { key: "Tab" }).defaultPrevented, false);
  assertActive(h, "source");
});

test("next-step controls open and focus their destination without resetting fields", () => {
  const h = setup(), value = h.field.value;
  h.fire(h.next[0], "click");
  assertActive(h, "character");
  assert.equal(h.document.activeElement, h.tab("character"));
  assert.equal(h.field.value, value);
});

test("invalid fields reveal their tab and enclosing details without stealing native focus", () => {
  const h = setup({ mode: "image" });
  h.connectLegacy();
  assert.equal(h.listeners.invalid[0].capture, true);
  h.invalid(h.field);
  assertActive(h, "character");
  assert.equal(h.detail.open, true);
  assert.equal(h.document.activeElement, null);
});

test("invalid fields cannot bypass the legacy active-request mode guard", () => {
  const h = setup({ mode: "image" });
  h.connectLegacy(true);
  h.invalid(h.field);
  assertActive(h, "image");
  assert.equal(h.detail.open, false);
});

test("settings expand only on request and synchronize their accessible state", () => {
  const h = setup(), settings = h.elements["character-api-setup"], button = h.elements["workspace-settings"];
  assert.equal(button.attributes["aria-expanded"], "false");
  h.api.open("character");
  assert.equal(settings.scrollCalls.length, 0);
  h.fire(button, "click");
  assert.equal(settings.open, true);
  assert.equal(button.attributes["aria-expanded"], "true");
  assert.equal(settings.scrollCalls.length, 1);
  h.fire(button, "click");
  assert.equal(settings.open, false);
  assert.equal(settings.scrollCalls.length, 1);
  settings.open = true;
  h.fire(settings, "toggle");
  assert.equal(button.attributes["aria-expanded"], "true");
  assertActive(h, "character");
});

test("unknown destinations are inert and optional controls can be omitted", () => {
  const h = setup({ optionalControls: false });
  assert.equal(h.api.open("unknown"), false);
  assertActive(h, "source");
  assert.equal(h.api.open("profile"), true);
  assertActive(h, "profile");
  assert.equal(setup({ missingTab: true }).api, undefined);
});

test("recommendation and revision requests keep their cancel controls reachable", () => {
  for (const busyId of ["recommend-design-api", "apply-design-candidate"]) {
    const h = setup();
    h.api.open("character");
    h.elements[busyId].setAttribute("aria-busy", "true");
    for (const name of ["source", "image", "profile"]) {
      assert.equal(h.api.open(name, { focus: true }), false);
      assertActive(h, "character");
      assert.equal(h.document.activeElement, h.tab("character"));
      assert.match(h.elements["workflow-status"].textContent, /취소/);
      assert.equal(h.elements["workflow-status"].classes.has("error"), true);
      assert.equal(h.workflow.value, "prompt");
    }
    h.elements[busyId].setAttribute("aria-busy", "false");
    assert.equal(h.api.open("image"), true);
    assertActive(h, "image");
    assert.equal(h.elements["workflow-status"].textContent, "");
    assert.equal(h.elements["workflow-status"].classes.has("error"), false);
  }
});

test("a prompt-mode rejection during recommendation returns to character but ordinary prompt stays on image", () => {
  const h = setup();
  h.api.open("image");
  h.elements["recommend-design-api"].setAttribute("aria-busy", "true");
  h.api.syncWorkflow("prompt");
  assertActive(h, "character");
  h.elements["recommend-design-api"].setAttribute("aria-busy", "false");
  h.api.open("image");
  h.api.syncWorkflow("prompt");
  assertActive(h, "image");
});

test("settings anchors expand the global details and focus its summary", () => {
  const h = setup(), settings = h.elements["character-api-setup"];
  h.api.open("profile");
  const event = h.fire(h.settingsLinks[0], "click");
  assert.equal(event.defaultPrevented, true);
  assert.equal(settings.open, true);
  assert.equal(h.elements["workspace-settings"].attributes["aria-expanded"], "true");
  assert.equal(h.document.activeElement, settings.summary);
  assert.equal(settings.summary.focusOptions.preventScroll, true);
  assert.equal(settings.scrollCalls.length, 1);
  assertActive(h, "profile");
  h.fire(h.settingsLinks[0], "click");
  assert.equal(settings.open, true);
});

test("source summary separates collected text from lorebook links and images", () => {
  const h = setup({ summary: true }), e = h.elements;
  assert.equal(e["workspace-source-summary"].textContent, "에피소드 0자 · 소개·등장인물 0자 · 설정집 링크 0개 · 이미지 0장");
  e["prompt-episode"].value = "새벽";
  e["prompt-episode"].dispatchEvent({ type: "input" });
  assert.match(e["workspace-source-summary"].textContent, /에피소드 2자/);
  e["prompt-episode"].value = "";
  e["prompt-concept"].value = "학교";
  e["prompt-character"].value = "서린";
  e["prompt-worldbook"].value = "이 텍스트를 설정집 본문 수집량으로 표시하지 않습니다.";
  e["character-import-sources"].anchors = [
    { href: "https://zeta-ai.io/ko/plots/character/profile", textContent: "캐릭터 설정" },
    { href: "https://zeta-ai.io/ko/lorebooks/world", textContent: "설정집" },
    { href: "https://zeta-ai.io/ko/lorebooks/world/?query=duplicate", textContent: "설정집" },
    { href: "https://zeta-ai.io/ko/lorebooks/another", textContent: "이름이 다른 링크" },
    { href: "not-a-url", textContent: "설정집" }
  ];
  e["profile-image-choice"].options = [{ value: "first" }, { value: "second" }];
  h.api.refreshSummary();
  assert.equal(e["workspace-source-summary"].textContent, "에피소드 0자 · 소개·등장인물 4자 · 설정집 링크 2개 · 이미지 2장");
  e["prompt-character"].value += "기록관";
  h.fire(e["prompt-character"], "input");
  assert.match(e["workspace-source-summary"].textContent, /소개·등장인물 7자/);
});

test("source summary refreshes after programmatic restoration and scoped import mutations", () => {
  const h = setup({ summary: true }), e = h.elements;
  assert.equal(h.observers.length, 1);
  assert.deepEqual(h.observers[0].targets.map(target => target.node), [e["character-import-sources"], e["profile-image-choice"]]);
  e["prompt-concept"].value = "복원한 소개";
  h.api.syncWorkflow("prompt");
  assert.match(e["workspace-source-summary"].textContent, /소개·등장인물 6자/);
  e["profile-image-choice"].options.push({ value: "imported-image" });
  h.observers[0].callback();
  assert.match(e["workspace-source-summary"].textContent, /이미지 1장$/);
});
