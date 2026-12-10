"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Editor = require("../extension/src/character-profile-editor.js");
const Profiles = require("../extension/src/character-profile-core.js");
const Service = require("../extension/src/character-profile-service.js");
const page = "https://frame.pingpong.ai/v1/index.html#run=test&host=https%3A%2F%2Fzeta-ai.io&locale=ko";
class Element {
  constructor(tag, text = "", attrs = {}) {
    this.tagName = tag.toUpperCase(); this.ownText = text; this.attrs = attrs;
    this.children = []; this.parentElement = null; this.isConnected = true; this.style = {};
    this.disabled = false; this.readOnly = false; this.events = []; this.clicks = 0;
  }
  append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } return this; }
  get textContent() { return [this.ownText, ...this.children.map(child => child.textContent)].join(" "); }
  getAttribute(key) { return Object.hasOwn(this.attrs, key) ? this.attrs[key] : null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  getClientRects() { return this.noLayout ? [] : [{}]; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll(selector) {
    const parts = selector.split(",").map(value => value.trim());
    const matches = node => parts.some(part => part === '[role="heading"]' ? node.attrs.role === "heading"
      : part === "#portal-container" ? node.attrs.id === "portal-container" : node.tagName.toLowerCase() === part);
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  dispatchEvent(event) { this.events.push(event.type); this.onEvent?.(event); return true; }
  click() { this.clicks++; throw new Error("Save/select must never be clicked"); }
}
class Input extends Element {
  constructor(value, attrs = {}) { super("input", "", { placeholder: "이름을 입력해주세요", ...attrs }); this.type = "text"; this.internal = value; }
  get value() { return this.internal; }
  set value(value) { this.internal = value; }
}
class Textarea extends Element {
  constructor(value, attrs = {}) { super("textarea", "", attrs); this.internal = value; }
  get value() { return this.internal; }
  set value(value) { this.internal = value; }
}
function fixture() {
  const name = new Input("기존 이름", { maxlength: "20" }), description = new Textarea("기존 설명", { maxlength: "1000" });
  const heading = new Element("h1", "대화 프로필 편집"), save = new Element("button", "이 프로필 선택하기");
  const form = new Element("section").append(new Element("header").append(heading), new Element("h2", "이름"), name,
    new Element("h2", "설명(선택)"), description, save);
  const portal = new Element("div", "", { id: "portal-container" }).append(form);
  const outside = new Textarea("대화 입력창은 유지"), root = new Element("body").append(outside, portal);
  const doc = { location: { href: page }, querySelectorAll: selector => root.querySelectorAll(selector),
    defaultView: { getComputedStyle: node => node.style, HTMLInputElement: Input, HTMLTextAreaElement: Textarea,
      Event: class { constructor(type, options) { this.type = type; Object.assign(this, options); } } } };
  const state = { time: 100, settle: async () => {} }; let serial = 0;
  const controller = Editor.createController({ doc, now: () => state.time, randomUUID: () => `document-token-${++serial}`, settle: () => state.settle() });
  const fill = (draft, probe = controller.probe()) => controller.fill({ ...probe, draft });
  return { doc, state, name, description, form, heading, save, portal, outside, controller, fill };
}
test("only the observed editor inside the Zeta portal is discovered; probe never edits inputs", () => {
  const f = fixture(), probe = f.controller.probe();
  assert.equal(probe.name, "기존 이름"); assert.equal(probe.descriptionChars, 5);
  assert.equal(probe.nameMaxLength, 20); assert.equal(probe.descriptionMaxLength, 1000);
  assert.equal(Object.hasOwn(probe, "description"), false);
  assert.deepEqual(f.name.events, []); assert.equal(f.outside.value, "대화 입력창은 유지");
  for (const url of ["https://evil.test/ko/rooms/a", "https://frame.pingpong.ai/v1/index.html#host=https://evil.test", "https://zeta-ai.io/ko/plots/a/profile"]) {
    f.doc.location.href = url; assert.equal(f.controller.probe(), null);
  }
});
test("native setters dispatch input/change, fill both draft fields, and never click select/save", async () => {
  const f = fixture(); let controlledWrites = 0;
  Object.defineProperty(f.name, "value", { get() { return this.internal; }, set() { controlledWrites++; } });
  assert.deepEqual(await f.fill({ name: "새 인물", description: "성격: 신중함\n외형: 회색 눈" }), { applied: true, saved: false });
  assert.equal(f.name.value, "새 인물"); assert.equal(controlledWrites, 0);
  assert.equal(f.description.value, "성격: 신중함\n외형: 회색 눈");
  assert.deepEqual(f.name.events, ["input", "change"]); assert.deepEqual(f.description.events, ["input", "change"]);
  assert.equal(f.save.clicks, 0); assert.equal(f.outside.value, "대화 입력창은 유지");
});

test("new profile creation accepts only its paired heading/button and never adds a profile", async () => {
  const f = fixture();
  f.doc.location.href = "https://zeta-ai.io/ko/rooms/release-test";
  f.heading.ownText = "새 대화 프로필";
  assert.equal(f.controller.probe(), null, "an unrelated title/button pair is not accepted");
  f.save.ownText = "추가하기"; f.save.disabled = true;
  f.name.value = ""; f.description.value = "";
  assert.deepEqual(await f.fill({ name: "새 인물", description: "이미지 없는 캐릭터 설정" }), { applied: true, saved: false });
  assert.equal(f.save.clicks, 0);
  assert.equal(f.name.value, "새 인물");
  assert.equal(f.description.value, "이미지 없는 캐릭터 설정");
});

test("v2 Zeta frames retain the same trusted-host requirement", () => {
  const f = fixture(); f.doc.location.href = page.replace('/v1/', '/v2/');
  assert.ok(f.controller.probe());
  for (const url of ['https://frame.pingpong.ai/v2/index.html#host=https://evil.test', page.replace('/v1/', '/v3/')]) {
    f.doc.location.href = url; assert.equal(f.controller.probe(), null);
  }
});

for (const scenario of require("./fixtures/release-character-cases.json")) {
  test(`release: ${scenario.title} recommendation becomes a complete image-free profile draft`, async () => {
    const Design = require("../extension/src/character-design-core.js");
    const source = { episode: scenario.episode, concept: scenario.concept, character: scenario.character,
      worldbook: "", target: "", appearance: "", scene: "", constraints: "" };
    const request = Design.buildRequest(source);
    assert.ok(request.text.includes(scenario.episode));
    const response = Design.parseImportedResponse(JSON.stringify({ schemaVersion: 1,
      candidates: [scenario.candidate] }));
    const selected = Design.selectCandidate(response, scenario.candidate.id);
    const draft = Profiles.normalizeDraft(Profiles.fromFields(selected.fields));
    assert.ok(draft.description.length <= 1000);
    for (const value of [scenario.candidate.personality, scenario.candidate.ability, scenario.candidate.appearance]) {
      assert.ok(draft.description.includes(value), "personality, abilities and appearance are not dropped");
    }
    for (const create of [false, true]) {
      const f = fixture();
      if (create) { f.heading.ownText = "새 대화 프로필"; f.save.ownText = "추가하기"; }
      assert.deepEqual(await f.fill(draft), { applied: true, saved: false });
      assert.equal(f.name.value, draft.name); assert.equal(f.description.value, draft.description);
      assert.equal(f.outside.value, "대화 입력창은 유지"); assert.equal(f.save.clicks, 0);
    }
  });
}
test("blank draft fields preserve the existing value and description exactly at 1000 is accepted", async () => {
  const f = fixture();
  await f.fill({ name: "", description: "설".repeat(1000) });
  assert.equal(f.name.value, "기존 이름"); assert.equal(f.description.value.length, 1000);
  await f.fill({ name: "새 이름", description: "" });
  assert.equal(f.description.value.length, 1000);
});
test("oversized fields reject before either field changes and narrower DOM maxlength is respected", async () => {
  for (const draft of [{ name: "가".repeat(21), description: "짧은 내용" }, { name: "새 이름", description: "가".repeat(1001) }]) {
    const f = fixture(); await assert.rejects(f.fill(draft));
    assert.equal(f.name.value, "기존 이름"); assert.equal(f.description.value, "기존 설명");
    assert.deepEqual(f.name.events, []); assert.deepEqual(f.description.events, []);
  }
});
test("changed text, DOM identity, route, expiry or a consumed revision cannot overwrite another draft", async () => {
  for (const mutate of [f => f.name.value = "직접 편집", f => f.description.value = "직접 설명",
    f => f.description.isConnected = false, f => f.doc.location.href += "&new=1", f => f.state.time += 120000,
    f => f.name.attrs.maxlength = "10"]) {
    const f = fixture(), probe = f.controller.probe(); mutate(f);
    await assert.rejects(f.fill({ name: "새 이름", description: "새 설명" }, probe), error => ["CHANGED", "TARGET"].includes(error.code));
    assert.deepEqual(f.name.events, []); assert.deepEqual(f.description.events, []);
  }
  const f = fixture(), probe = f.controller.probe();
  await f.fill({ name: "새 이름", description: "새 설명" }, probe);
  await assert.rejects(f.fill({ name: "또 다른 이름", description: "또 다른 설명" }, probe), { code: "CHANGED" });
});
test("hidden, ambiguous or read-only editors cannot be used as an arbitrary input target", () => {
  const hidden = fixture(); hidden.form.style.display = "none"; assert.equal(hidden.controller.probe(), null);
  const duplicate = fixture(), other = fixture(); duplicate.portal.append(other.form);
  assert.throws(() => duplicate.controller.probe(), { code: "TARGET" });
  const locked = fixture(); locked.description.readOnly = true; assert.throws(() => locked.controller.probe(), { code: "TARGET" });
  const unrelated = fixture(); unrelated.heading.ownText = "다른 설정"; assert.equal(unrelated.controller.probe(), null);
});
test("a failed controlled update rolls back only our own values and does not overwrite a new user edit", async () => {
  const f = fixture();
  f.description.onEvent = event => { if (event.type === "input") f.description.internal = "기존 설명"; };
  await assert.rejects(f.fill({ name: "새 이름", description: "새 설명" }), { code: "APPLY" });
  assert.equal(f.name.value, "기존 이름"); assert.equal(f.description.value, "기존 설명");
  const edited = fixture(); edited.state.settle = async () => { edited.description.value = "사용자가 새로 입력"; };
  await assert.rejects(edited.fill({ name: "새 이름", description: "새 설명" }), { code: "APPLY" });
  assert.equal(edited.description.value, "사용자가 새로 입력"); assert.equal(edited.name.value, "기존 이름");
});
test("message bridge ignores foreign senders, wrong documents and pages without an editor", async () => {
  const f = fixture(); let listener;
  const controller = Editor.install({ doc: f.doc, chromeApi: { runtime: { id: "own-extension", onMessage: { addListener: fn => listener = fn } } } });
  const replies = [];
  listener({ type: "ZETA_PROFILE_EDITOR_PROBE" }, { id: "foreign" }, value => replies.push(value));
  listener({ type: "ZETA_PROFILE_EDITOR_PROBE" }, { id: "own-extension", tab: { id: 1 } }, value => replies.push(value));
  listener({ type: "ZETA_PROFILE_EDITOR_FILL", documentToken: "another-document" }, { id: "own-extension" }, value => replies.push(value));
  assert.deepEqual(replies, []);
  listener({ type: "ZETA_PROFILE_EDITOR_PROBE" }, { id: "own-extension" }, value => replies.push(value));
  assert.equal(replies[0].editor.documentToken, controller.documentToken);
  f.heading.ownText = "다른 설정";
  listener({ type: "ZETA_PROFILE_EDITOR_PROBE" }, { id: "own-extension" }, value => replies.push(value));
  assert.equal(replies.length, 1);
});

test("written character fields travel through the actual preview service into only the bound profile draft", async () => {
  const f = fixture();
  const sender = { id: "extension-id", frameId: 0, url: "chrome-extension://extension-id/options.html", tab: { id: 10, windowId: 1 } };
  const chromeApi = { runtime: { id: "extension-id" }, tabs: {
    async query() { return [{ id: 10, windowId: 1 }, { id: 20, windowId: 1 }]; },
    async get(id) { return { id, windowId: 1 }; },
    async sendMessage(tabId, message) {
      assert.equal(tabId, 20);
      return message.type === "ZETA_PROFILE_EDITOR_PROBE" ? { ok: true, editor: f.controller.probe() }
        : { ok: true, ...await f.controller.fill(message) };
    }
  } };
  const service = Service.createService({ chromeApi, randomUUID: () => "preview-token-123" });
  const { target } = await service.handle({ type: "ZETA_PROFILE_EDITOR_INSPECT" }, sender);
  const draft = Profiles.fromFields({ target: "이름: 새 인물\n성격·말투: 차분함", appearance: "머리·눈: 검은 머리", scene: "", constraints: "유지할 설정: 친절함" });
  const result = await service.handle({ type: "ZETA_PROFILE_EDITOR_APPLY", token: target.token, draft }, sender);
  assert.deepEqual(result, { applied: true, saved: false });
  assert.equal(f.name.value, "새 인물"); assert.equal(f.description.value, draft.description);
  assert.equal(f.save.clicks, 0); assert.equal(f.outside.value, "대화 입력창은 유지");
});
