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
    const matches = node => parts.some(part => part.startsWith('[role="') ? node.attrs.role === part.slice(7, -2)
      : part === "a[href]" ? node.tagName === "A" && node.hasAttribute("href")
      : part === "#portal-container" ? node.attrs.id === "portal-container" : node.tagName.toLowerCase() === part);
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  dispatchEvent(event) { this.events.push(event.type); this.onEvent?.(event); return true; }
  click() { this.clicks++; if (this.onClick) return this.onClick(); throw new Error("Save/select must never be clicked"); }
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
  return { doc, state, root, name, description, form, heading, save, portal, outside, controller, fill };
}
test("only the observed editor inside the Zeta portal is discovered; probe never edits inputs", () => {
  const f = fixture(), probe = f.controller.probe();
  assert.equal(probe.name, "기존 이름"); assert.equal(probe.descriptionChars, 5);
  assert.equal(probe.nameMaxLength, 20); assert.equal(probe.descriptionMaxLength, 1000);
  assert.equal(Object.hasOwn(probe, "description"), false);
  assert.deepEqual(f.name.events, []); assert.equal(f.outside.value, "대화 입력창은 유지");
  for (const url of ["https://evil.test/ko/rooms/a", "https://frame.pingpong.ai/v1/index.html#host=https://evil.test", "https://zeta-ai.io/ko/plots/a/edit"]) {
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

function navigationFixture(start = "plot", ctaLabel = "대화 시작하기") {
  const f = fixture(), history = [];
  const cta = new Element("button", ctaLabel), menu = new Element("button", "", { "aria-label": "Open chat menu" });
  const profiles = new Element("button", "대화 프로필 기존 이름"), edit = new Element("button", "", { "aria-label": "edit-my-plot-chat-profile" });
  const send = new Element("button", "메시지 보내기"), reusable = new Element("button", "", { "aria-label": "edit-user-profile-one" });
  const chatDialog = new Element("section", "", { role: "dialog", "aria-label": "Chat menu" }).append(profiles);
  const profileDialog = new Element("section", "", { role: "dialog", "aria-label": "대화 프로필" }).append(edit, reusable);
  function show(stage) {
    f.doc.location.href = stage === "plot" ? "https://zeta-ai.io/ko/plots/plot-123/profile" : "https://zeta-ai.io/ko/rooms/room-123";
    f.portal.hidden = stage !== "editor";
    f.root.children = [];
    f.root.append(f.outside, f.portal, send);
    if (stage === "plot") f.root.append(cta);
    if (stage === "room") f.root.append(menu);
    if (stage === "menu") f.root.append(menu, chatDialog);
    if (stage === "profiles") f.root.append(menu, profileDialog);
  }
  for (const [node, action, next] of [[cta, "enter-room", "room"], [menu, "open-menu", "menu"],
    [profiles, "open-profiles", "profiles"], [edit, "edit-profile", "editor"]]) {
    node.onClick = () => { history.push(action); show(next); };
  }
  show(start);
  return { ...f, history, cta, menu, profiles, edit, send, reusable, chatDialog, profileDialog, show };
}

function serviceForNavigation(f) {
  const sender = { id: "extension-id", frameId: 0, url: "chrome-extension://extension-id/options.html", tab: { id: 10, windowId: 1 } };
  const messages = [];
  const chromeApi = { runtime: { id: "extension-id" }, tabs: {
    async query() { return [{ id: 10, windowId: 1 }, { id: 20, windowId: 1 }]; },
    async get(id) { return { id, windowId: 1 }; },
    async sendMessage(tabId, message) {
      assert.equal(tabId, 20); messages.push(message.type);
      if (message.type === "ZETA_PROFILE_EDITOR_PROBE") {
        const editor = f.controller.probe(); return editor ? { ok: true, editor } : undefined;
      }
      if (message.type === "ZETA_PROFILE_NAV_PROBE") {
        const navigation = f.controller.navigationProbe(); return navigation ? { ok: true, navigation } : undefined;
      }
      if (message.type === "ZETA_PROFILE_NAV_STEP") return { ok: true, ...f.controller.navigate(message) };
      if (message.type === "ZETA_PROFILE_EDITOR_FILL") return { ok: true, ...await f.controller.fill(message) };
      throw new Error(`Unexpected message ${message.type}`);
    }
  } };
  let serial = 0;
  const service = Service.createService({ chromeApi, randomUUID: () => `preview-token-${++serial}`, navigationPollMs: 1, navigationTimeoutMs: 1000 });
  return { messages, handle: message => service.handle(message, sender) };
}

test("actual service opens the profile from start, resume, room, menu, list and existing editor before explicit apply", async () => {
  const cases = [
    ["plot", "대화 시작하기", ["enter-room", "open-menu", "open-profiles", "edit-profile"]],
    ["plot", "이어하기", ["enter-room", "open-menu", "open-profiles", "edit-profile"]],
    ["plot", "이어서 대화하기", ["enter-room", "open-menu", "open-profiles", "edit-profile"]],
    ["room", "", ["open-menu", "open-profiles", "edit-profile"]],
    ["menu", "", ["open-profiles", "edit-profile"]],
    ["profiles", "", ["edit-profile"]],
    ["editor", "", []]
  ];
  for (const [stage, label, expected] of cases) {
    const f = navigationFixture(stage, label), service = serviceForNavigation(f);
    const { target } = await service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN" });
    assert.deepEqual(f.history, expected, `${stage}: ${label}`);
    assert.equal(f.name.value, "기존 이름"); assert.equal(f.description.value, "기존 설명");
    assert.deepEqual(f.name.events, []); assert.deepEqual(f.description.events, []);
    assert.ok(!service.messages.includes("ZETA_PROFILE_EDITOR_FILL"));
    const draft = Profiles.fromFields({ target: "이름: 새 인물\n성격: 차분함", appearance: "회색 눈",
      scene: "이미지 전용 항구", constraints: "이미지 전용 역광 제외" });
    assert.deepEqual(await service.handle({ type: "ZETA_PROFILE_EDITOR_APPLY", token: target.token, draft }), { applied: true, saved: false });
    assert.equal(f.name.value, "새 인물"); assert.equal(f.description.value, draft.description);
    assert.ok(!f.description.value.includes("이미지 전용"));
    assert.equal(f.save.clicks, 0); assert.equal(f.send.clicks, 0); assert.equal(f.reusable.clicks, 0);
    assert.equal(f.outside.value, "대화 입력창은 유지");
  }
});

test("profile navigation tolerates joined inline labels and names while completing open and apply without saving", async () => {
  const labels = [
    button => { button.ownText = "대화 프로필강시혁"; },
    button => { button.ownText = "대화프로필강시혁"; },
    button => {
      button.ownText = "";
      button.append(new Element("span", "대화 프로필"), new Element("span", "강시혁"));
      // Real DOM textContent concatenates sibling elements without inserting spaces.
      Object.defineProperty(button, "textContent", { get() { return this.children.map(child => child.textContent.trim()).join(""); } });
    }
  ];
  for (const setLabel of labels) {
    const f = navigationFixture("plot", "이어서 대화하기");
    setLabel(f.profiles);
    const service = serviceForNavigation(f);
    const { target } = await service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN" });
    assert.deepEqual(f.history, ["enter-room", "open-menu", "open-profiles", "edit-profile"]);
    assert.equal(f.name.value, "기존 이름"); assert.equal(f.description.value, "기존 설명");
    const draft = Profiles.fromFields({ target: "이름: 강시혁\n성격: 신중함", appearance: "검은 머리",
      scene: "이미지 전용 장면", constraints: "이미지 전용 유지 조건" });
    assert.deepEqual(await service.handle({ type: "ZETA_PROFILE_EDITOR_APPLY", token: target.token, draft }), { applied: true, saved: false });
    assert.equal(f.name.value, draft.name); assert.equal(f.description.value, draft.description);
    assert.equal(f.profiles.clicks, 1); assert.equal(f.edit.clicks, 1);
    assert.equal(f.save.clicks, 0); assert.equal(f.send.clicks, 0); assert.equal(f.reusable.clicks, 0);
    assert.equal(f.outside.value, "대화 입력창은 유지");
  }
});

test("navigation probes are read-only and stable while consumed steps cannot be replayed", () => {
  const f = navigationFixture("room");
  f.menu.onClick = () => {};
  const first = f.controller.navigationProbe(), again = f.controller.navigationProbe();
  assert.deepEqual(again, first); assert.equal(first.kind, "open-menu");
  assert.equal(f.menu.clicks, 0); assert.equal(f.controller.probe(), null);
  assert.equal(f.controller.navigate({ ...first, documentToken: "wrong-document" }), null);
  assert.equal(f.menu.clicks, 0);
  assert.deepEqual(f.controller.navigate(first), { navigated: true });
  assert.deepEqual(f.controller.navigationProbe(), first, "same node retains consumed token to prevent duplicate actions");
  assert.throws(() => f.controller.navigate(first), { code: "CHANGED" });
  assert.equal(f.menu.clicks, 1); assert.deepEqual(f.name.events, []);
});

test("reprobing recovers an unused navigation token after expiry, clock rollback or a valid label change", () => {
  const changes = [
    f => { f.state.time += 120000; },
    f => { f.state.time = 0; },
    f => { f.cta.ownText = "대화하기"; }
  ];
  for (const change of changes) {
    const f = navigationFixture("plot"), oldStep = f.controller.navigationProbe();
    change(f);
    assert.throws(() => f.controller.navigate(oldStep), { code: "CHANGED" });
    assert.equal(f.cta.clicks, 0);
    const freshStep = f.controller.navigationProbe();
    assert.notEqual(freshStep.actionToken, oldStep.actionToken);
    assert.equal(freshStep.documentToken, oldStep.documentToken);
    assert.equal(freshStep.label, f.cta.ownText);
    assert.deepEqual(f.controller.navigationProbe(), freshStep, "the renewed token remains stable before use");
    assert.throws(() => f.controller.navigate(oldStep), { code: "CHANGED" });
    assert.deepEqual(f.controller.navigate(freshStep), { navigated: true });
    assert.equal(f.cta.clicks, 1); assert.deepEqual(f.history, ["enter-room"]);
    assert.equal(f.save.clicks, 0); assert.equal(f.send.clicks, 0);
    assert.deepEqual(f.name.events, []); assert.deepEqual(f.description.events, []);
  }
});

test("expiry, clock rollback and valid label changes cannot renew an already consumed navigation action", () => {
  const changes = [
    f => { f.state.time += 120000; },
    f => { f.state.time = 0; },
    f => { f.cta.ownText = "대화하기"; }
  ];
  for (const change of changes) {
    const f = navigationFixture("plot");
    f.cta.onClick = () => {};
    const consumedStep = f.controller.navigationProbe();
    assert.deepEqual(f.controller.navigate(consumedStep), { navigated: true });
    change(f);
    const retryStep = f.controller.navigationProbe();
    assert.deepEqual(retryStep, consumedStep, "the same clicked control must not gain a replayable token");
    assert.throws(() => f.controller.navigate(retryStep), { code: "CHANGED" });
    assert.equal(f.cta.clicks, 1); assert.equal(f.save.clicks, 0); assert.equal(f.send.clicks, 0);
  }
});

test("navigation rejects changed DOM, label, route, expiry or disabled/hidden controls before clicking", () => {
  const changes = [
    f => { f.menu.attrs["aria-label"] = "Other menu"; },
    f => { f.menu.hidden = true; },
    f => { f.menu.disabled = true; },
    f => { f.menu.attrs["aria-disabled"] = "true"; },
    f => { f.menu.isConnected = false; },
    f => { f.root.children = [new Element("button", "", { "aria-label": "Open chat menu" })]; },
    f => { f.doc.location.href = "https://zeta-ai.io/ko/rooms/another-room"; },
    f => { f.doc.location.href = "https://evil.test/ko/rooms/room-123"; },
    f => { f.state.time += 120000; },
    f => { f.state.time = 0; }
  ];
  for (const change of changes) {
    const f = navigationFixture("room"), step = f.controller.navigationProbe(); change(f);
    assert.throws(() => f.controller.navigate(step), { code: "CHANGED" });
    assert.equal(f.menu.clicks, 0); assert.equal(f.save.clicks, 0); assert.deepEqual(f.name.events, []);
  }
});

test("navigation prioritizes the plot-specific edit and refuses ambiguous reusable profiles", () => {
  const f = navigationFixture("profiles");
  f.profileDialog.append(new Element("button", "", { "aria-label": "edit-user-profile-two" }));
  assert.equal(Editor.findNavigationAction(f.doc).node, f.edit);
  f.edit.hidden = true;
  assert.throws(() => Editor.findNavigationAction(f.doc), { code: "MULTIPLE" });
  assert.throws(() => f.controller.navigationProbe(), { code: "MULTIPLE" });
  assert.equal(f.reusable.clicks, 0); assert.equal(f.edit.clicks, 0);
  f.profileDialog.children = [f.reusable];
  assert.equal(Editor.findNavigationAction(f.doc).node, f.reusable);
});

test("only the explicit add-profile action opens an empty editor without saving it", async () => {
  const f = navigationFixture("profiles"), add = new Element("button", "대화 프로필 추가");
  f.profileDialog.children = []; f.profileDialog.append(add);
  add.onClick = () => {
    f.heading.ownText = "새 대화 프로필"; f.save.ownText = "추가하기";
    f.name.value = ""; f.description.value = ""; f.show("editor");
  };
  assert.equal(Editor.findNavigationAction(f.doc).kind, "add-profile");
  const service = serviceForNavigation(f), { target } = await service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN" });
  assert.equal(add.clicks, 1); assert.equal(f.name.value, ""); assert.equal(f.description.value, "");
  assert.equal(f.save.clicks, 0);
  await service.handle({ type: "ZETA_PROFILE_EDITOR_APPLY", token: target.token, draft: { name: "새 캐릭터", description: "직접 쓴 설정" } });
  assert.equal(f.name.value, "새 캐릭터"); assert.equal(f.save.clicks, 0);
});

test("unrelated dialogs, ambiguous start controls and untrusted hosts never trigger navigation", () => {
  const modal = navigationFixture("room");
  modal.root.append(new Element("section", "", { role: "dialog", "aria-label": "에피소드 선택" }));
  assert.equal(modal.controller.navigationProbe(), null); assert.equal(modal.menu.clicks, 0);
  const duplicate = navigationFixture("plot"); duplicate.root.append(new Element("button", "대화 시작하기"));
  assert.throws(() => duplicate.controller.navigationProbe(), { code: "MULTIPLE" });
  assert.equal(duplicate.cta.clicks, 0);
  const resume = navigationFixture("plot", "이어하기"), start = new Element("button", "대화 시작하기"); resume.root.append(start);
  assert.equal(Editor.findNavigationAction(resume.doc).node, resume.cta, "resume takes precedence over creating another room");
  for (const url of ["http://zeta-ai.io/ko/rooms/a", "https://zeta-ai.io.evil.test/ko/rooms/a", "https://evil.test/ko/plots/a/profile",
    "https://frame.pingpong.ai/v2/index.html#host=https://evil.test", "https://zeta-ai.io/ko/plots/a/edit"]) {
    const f = navigationFixture("room"); f.doc.location.href = url;
    assert.equal(f.controller.navigationProbe(), null); assert.equal(f.menu.clicks, 0);
  }
});

test("navigation message bridge ignores foreign senders and other document tokens", () => {
  const f = navigationFixture("room"); let listener;
  Editor.install({ doc: f.doc, chromeApi: { runtime: { id: "own-extension", onMessage: { addListener: value => listener = value } } } });
  const replies = [], respond = value => replies.push(value);
  listener({ type: "ZETA_PROFILE_NAV_PROBE" }, { id: "foreign" }, respond);
  listener({ type: "ZETA_PROFILE_NAV_PROBE" }, { id: "own-extension", tab: { id: 7 } }, respond);
  listener({ type: "ZETA_PROFILE_NAV_STEP", documentToken: "wrong" }, { id: "own-extension" }, respond);
  assert.deepEqual(replies, []); assert.equal(f.menu.clicks, 0);
  listener({ type: "ZETA_PROFILE_NAV_PROBE" }, { id: "own-extension" }, respond);
  assert.equal(replies[0].navigation.kind, "open-menu");
  listener({ type: "ZETA_PROFILE_NAV_STEP", ...replies[0].navigation }, { id: "own-extension" }, respond);
  assert.deepEqual(replies[1], { ok: true, navigated: true }); assert.equal(f.menu.clicks, 1);
});
