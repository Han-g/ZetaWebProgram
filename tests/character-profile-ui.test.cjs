"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../extension/src/character-profile-core.js");
const script = fs.readFileSync(path.join(__dirname, "../extension/src/character-profile-ui.js"), "utf8");
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
class Element {
  constructor() {
    this.value = ""; this.textContent = ""; this.hidden = false; this.disabled = false; this.listeners = {}; this.attributes = {};
    this.classes = new Set(); this.classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) };
  }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  setAttribute(name, value) { this.attributes[name] = value; }
  set innerHTML(_) { throw new Error("User input cannot be rendered as HTML"); }
}
const destination = () => ({ token: "prepared-editor-1", tabId: 5, tabIndex: 1, plotId: "work-a", label: "제타 대화 프로필", name: "기존 이름",
  descriptionChars: 125, nameMaxLength: 30, descriptionMaxLength: 1000 });
function setup(overrides = {}) {
  const ids = ["profile-prepare", "profile-preview", "profile-target-info", "profile-draft-name", "profile-draft-description",
    "profile-confirmation", "profile-confirm-detail", "profile-confirm-write", "profile-confirm-cancel",
    "profile-draft-count", "profile-apply", "profile-apply-status", ...["target", "appearance", "scene", "constraints"].map(key => `prompt-${key}`)];
  const el = Object.fromEntries(ids.map(id => [id, new Element()]));
  el["profile-preview"].hidden = true;
  el["profile-confirmation"].hidden = true;
  if (overrides.initialPreview) {
    el["profile-preview"].hidden = false;
    el["profile-draft-name"].value = overrides.initialPreview.name;
    el["profile-draft-description"].value = overrides.initialPreview.description;
  }
  const state = { messages: [], sourcePlotId: overrides.sourcePlotId ?? "work-a" };
  const context = { ZetaCharacterProfileCore: overrides.missingCore ? undefined : Core,
    ZetaCharacterPromptUI: { getSourcePlotId: () => state.sourcePlotId },
    document: { getElementById: id => el[id] }, chrome: { runtime: { async sendMessage(message) {
      state.messages.push(structuredClone(message));
      if (overrides.sendMessage) return overrides.sendMessage(message, state);
      return ["ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_OPEN"].includes(message.type) ? { ok: true, target: destination() }
        : { ok: true, applied: true, saved: false };
    } } }, fetch() { throw new Error("Profile UI cannot call an external API"); } };
  vm.runInNewContext(script, context, { filename: "character-profile-ui.js" });
  function fire(id, type, value) {
    if (value !== undefined) el[id].value = value;
    for (const fn of el[id].listeners[type] || []) fn({ preventDefault() {} });
  }
  async function prepare(text = "이름: 서린\n성격·말투: 차분한 기록관") {
    fire("prompt-target", "input", text); fire("profile-prepare", "click"); await settle();
  }
  return { el, state, fire, prepare, profileUI: context.ZetaCharacterProfileUI };
}

test("an empty editor check leads to one explicit open and fill with the edited preview", async () => {
  const h = setup({ sendMessage(message) {
    if (message.type === "ZETA_PROFILE_EDITOR_INSPECT") return { ok: false, code: "TARGET", error: "아직 열린 창 없음" };
    if (message.type === "ZETA_PROFILE_EDITOR_OPEN") return { ok: true, target: destination() };
    return { ok: true, applied: true, saved: false };
  } });
  await h.prepare();
  assert.deepEqual(h.state.messages.map(m => m.type), ["ZETA_PROFILE_EDITOR_INSPECT"]);
  assert.equal(h.el["profile-target-info"].textContent, "");
  assert.match(h.el["profile-apply-status"].textContent, /열린 편집창이 없습니다.*제타에 적용/);
  assert.equal(h.el["profile-apply-status"].classes.has("error"), false);
  h.fire("profile-draft-description", "input", "가".repeat(857));
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.messages.map(m => m.type), [
    "ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_OPEN", "ZETA_PROFILE_EDITOR_APPLY"
  ]);
  assert.deepEqual(h.state.messages[2].draft, { name: "서린", description: "가".repeat(857) });
  assert.match(h.el["profile-apply-status"].textContent, /입력칸에 채웠습니다/);
  assert.match(h.el["profile-target-info"].textContent, /기존 설명 125자/);
});

test("ambiguity stops before fill and removes stale preview target information", async () => {
  const h = setup({ sendMessage: () => ({ ok: false, code: "MULTIPLE", error: "원하는 카드의 연필을 눌러 주세요." }) });
  h.fire("prompt-target", "input", "이름: 서린");
  h.el["profile-target-info"].textContent = "이전 대상";
  h.fire("profile-apply", "click"); await settle();
  assert.equal(h.el["profile-target-info"].textContent, "");
  assert.equal(h.el["profile-apply-status"].classes.has("error"), true);
  assert.match(h.el["profile-apply-status"].textContent, /연필/);
  assert.deepEqual(h.state.messages.map(m => m.type), ["ZETA_PROFILE_EDITOR_OPEN"]);
});

test("prepare is read-only and applying sends only the editable draft without saving", async () => {
  const { el, state, fire, prepare } = setup();
  await prepare();
  assert.deepEqual(state.messages, [{ type: "ZETA_PROFILE_EDITOR_INSPECT", sourcePlotId: "work-a" }]);
  assert.equal(el["profile-preview"].hidden, false);
  assert.equal(el["profile-draft-name"].value, "서린");
  assert.match(el["profile-draft-description"].value, /차분한 기록관/);
  assert.match(el["profile-target-info"].textContent, /기존 이름.*125자/);
  assert.equal(el["profile-apply"].disabled, false);
  fire("profile-draft-description", "input", "직접 고친 설명\n<html>문자 그대로</html>");
  fire("profile-apply", "click"); await settle();
  assert.deepEqual(state.messages[1], { type: "ZETA_PROFILE_EDITOR_APPLY", token: "prepared-editor-1",
    draft: { name: "서린", description: "직접 고친 설명\n<html>문자 그대로</html>" } });
  assert.match(el["profile-apply-status"].textContent, /저장·선택 버튼은 누르지 않았습니다/);
  assert.equal(el["profile-apply"].disabled, false, "an explicit repeat apply opens a fresh target rather than reusing the consumed token");
  assert.equal(state.messages.length, 2);
});

test("restored profile edits survive target inspection but never restore a stale apply token", async () => {
  const h = setup();
  h.fire("prompt-target", "input", "이름: 원본 이름\n성격: 원본 성격");
  assert.equal(h.profileUI.restoreDraft({ name: "편집한 이름", description: "편집한 설명\n둘째 줄", visible: true }), true);
  assert.equal(h.el["profile-apply"].disabled, false);
  assert.equal(h.state.messages.length, 0, "restoration itself never opens or fills a Zeta page");
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.messages.map(message => message.type), ["ZETA_PROFILE_EDITOR_OPEN", "ZETA_PROFILE_EDITOR_APPLY"]);
  assert.deepEqual(h.state.messages[1].draft, { name: "편집한 이름", description: "편집한 설명\n둘째 줄" });
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-draft-description"].value, "편집한 설명\n둘째 줄");
  assert.equal(h.el["profile-draft-name"].value, "편집한 이름");
  assert.equal(h.el["profile-apply"].disabled, false);
  h.fire("prompt-target", "input", "이름: 다음 이름\n성격: 새로운 설정");
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-draft-name"].value, "다음 이름");
  assert.match(h.el["profile-draft-description"].value, /새로운 설정/);
});

test("rechecking a target preserves direct preview edits and deliberately blank name fields", async () => {
  const h = setup(); await h.prepare();
  h.fire("profile-draft-name", "input", "직접 고친 이름");
  h.fire("profile-draft-description", "input", "사용자가 줄인 설명\n편집 그대로");
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-draft-name"].value, "직접 고친 이름");
  assert.equal(h.el["profile-draft-description"].value, "사용자가 줄인 설명\n편집 그대로");
  assert.equal(h.el["profile-apply"].disabled, false);
  h.fire("profile-draft-name", "input", "");
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-draft-name"].value, "");
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.messages.at(-1).draft, { name: "", description: "사용자가 줄인 설명\n편집 그대로" });
});

test("failed inspection and expired application retries retain the current edited preview", async () => {
  let failInspect = true, failApply = true;
  const h = setup({ sendMessage: async message => {
    if (message.type === "ZETA_PROFILE_EDITOR_INSPECT") {
      if (failInspect) { failInspect = false; return { ok: false, error: "편집창을 열어 주세요." }; }
      return { ok: true, target: destination() };
    }
    if (failApply) { failApply = false; return { ok: false, error: "적용 대상이 만료되었습니다. 다시 확인해 주세요." }; }
    return { ok: true, applied: true, saved: false };
  } });
  await h.prepare();
  assert.equal(h.el["profile-apply"].disabled, false, "failed read-only inspection does not prevent automatic opening");
  h.fire("profile-draft-name", "input", "실패 뒤 편집한 이름");
  h.fire("profile-draft-description", "input", "실패 뒤 다듬은 설명");
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-draft-description"].value, "실패 뒤 다듬은 설명");
  h.fire("profile-apply", "click"); await settle();
  assert.match(h.el["profile-apply-status"].textContent, /만료/);
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-draft-name"].value, "실패 뒤 편집한 이름");
  assert.equal(h.el["profile-draft-description"].value, "실패 뒤 다듬은 설명");
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.messages.at(-1).draft, { name: "실패 뒤 편집한 이름", description: "실패 뒤 다듬은 설명" });
});

test("only a changed character source regenerates an edited preview, including silent programmatic source changes", async () => {
  for (const dispatch of [true, false]) {
    const h = setup(); await h.prepare();
    h.fire("profile-draft-description", "input", "예전 인물에 맞춰 편집");
    const next = "이름: 새 인물\n성격·말투: 활발한 항해사";
    if (dispatch) h.fire("prompt-target", "input", next);
    else h.el["prompt-target"].value = next;
    h.fire("profile-prepare", "click"); await settle();
    assert.equal(h.el["profile-draft-name"].value, "새 인물");
    assert.match(h.el["profile-draft-description"].value, /활발한 항해사/);
    assert.ok(!h.el["profile-draft-description"].value.includes("예전 인물"));
  }
});

test("a draft restored before profile-controller initialization retains its edits on prepare", async () => {
  const h = setup({ initialPreview: { name: "먼저 복원한 이름", description: "먼저 복원한 설명" } });
  assert.equal(h.el["profile-apply"].disabled, false);
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-draft-name"].value, "먼저 복원한 이름");
  assert.equal(h.el["profile-draft-description"].value, "먼저 복원한 설명");
  assert.equal(h.state.messages.length, 1);
});

test("existing name is used when source has none and blank preview fields explicitly preserve fields", async () => {
  const { el, state, fire, prepare } = setup();
  await prepare("차분한 기록관");
  assert.equal(el["profile-draft-name"].value, "기존 이름");
  fire("profile-draft-name", "input", "");
  fire("profile-apply", "click"); await settle();
  assert.equal(state.messages[1].draft.name, "");
  assert.match(el["profile-draft-count"].textContent, /빈 칸은 기존 입력 유지/);
  const nameOnly = setup(); await nameOnly.prepare("이름: 새 이름");
  assert.equal(nameOnly.el["profile-draft-description"].value, "");
  nameOnly.fire("profile-apply", "click"); await settle();
  assert.equal(nameOnly.state.messages[1].draft.description, "");
});

test("over-limit preview is retained and blocks fill until the user edits it", async () => {
  const { el, state, fire, prepare } = setup();
  const source = "설정".repeat(650);
  await prepare(source);
  const original = `[역할·성격·관계]\n${source}`;
  assert.equal(el["profile-draft-description"].value, original);
  assert.equal(el["prompt-target"].value, source);
  assert.equal(el["profile-apply"].disabled, true);
  assert.match(el["profile-apply-status"].textContent, /1,000자 이내/);
  fire("profile-apply", "click"); await settle();
  assert.equal(state.messages.length, 1);
  fire("profile-draft-description", "input", "정리한 설명");
  assert.equal(el["profile-apply"].disabled, false);
  fire("profile-apply", "click"); await settle();
  assert.equal(state.messages[1].draft.description, "정리한 설명");
});

test("destination-specific lower name and description limits are honored", async () => {
  const { el, state, fire, prepare } = setup({ sendMessage: async () => ({ ok: true,
    target: { ...destination(), nameMaxLength: 4, descriptionMaxLength: 20 } }) });
  await prepare("이름: 다섯글자이름\n짧은 설명");
  assert.equal(el["profile-apply"].disabled, true);
  assert.match(el["profile-apply-status"].textContent, /이름 한도는 4자/);
  fire("profile-draft-name", "input", "서린");
  fire("profile-draft-description", "input", "설명".repeat(11));
  assert.equal(el["profile-apply"].disabled, true);
  assert.match(el["profile-apply-status"].textContent, /설명 한도는 20자/);
  assert.equal(state.messages.length, 1);
});

test("missing or malformed editor cannot become an apply target", async () => {
  for (const reply of [{ ok: false, error: "대화 프로필 편집창을 열어 주세요." }, { ok: true, target: { ...destination(), token: "bad token" } }]) {
    const { el, state, fire, prepare } = setup({ sendMessage: async () => reply });
    await prepare();
    assert.equal(el["profile-apply"].disabled, false);
    assert.match(el["profile-apply-status"].textContent, /편집창/);
    fire("profile-apply", "click"); await settle();
    assert.equal(state.messages.length, 2);
    assert.equal(state.messages[1].type, "ZETA_PROFILE_EDITOR_OPEN");
    assert.equal(state.messages.some(message => message.type === "ZETA_PROFILE_EDITOR_APPLY"), false);
  }
});

test("source changes reacquire a fresh target including programmatic edits", async () => {
  for (const dispatch of [true, false]) {
    const { el, state, fire, prepare } = setup(); await prepare();
    if (dispatch) fire("prompt-appearance", "input", "새 외형");
    else el["prompt-appearance"].value = "새 외형";
    fire("profile-apply", "click"); await settle();
    assert.deepEqual(state.messages.map(message => message.type), ["ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_OPEN", "ZETA_PROFILE_EDITOR_APPLY"]);
    assert.match(state.messages[2].draft.description, /새 외형/);
  }
});

test("late inspection cannot replace a newer source or destination", async () => {
  const first = deferred(), second = deferred();
  const { el, state, fire } = setup({ sendMessage: (_message, state) => state.messages.length === 1 ? first.promise : second.promise });
  fire("prompt-target", "input", "이름: 먼저\n기록관"); fire("profile-prepare", "click");
  fire("profile-prepare", "click");
  assert.equal(state.messages.length, 1);
  fire("prompt-target", "input", "이름: 나중\n항해사"); fire("profile-prepare", "click");
  second.resolve({ ok: true, target: { ...destination(), token: "new-target", label: "새 편집창" } }); await settle();
  first.resolve({ ok: true, target: { ...destination(), label: "오래된 편집창" } }); await settle();
  assert.equal(el["profile-draft-name"].value, "나중");
  assert.match(el["profile-target-info"].textContent, /새 편집창/);
  assert.ok(!el["profile-target-info"].textContent.includes("오래된"));
  assert.equal(el["profile-apply"].disabled, false);
});

test("empty source clears an older preview and does not inspect again", async () => {
  const { el, state, fire, prepare } = setup(); await prepare();
  fire("prompt-target", "input", "이름: \n성격·말투: "); fire("profile-prepare", "click"); await settle();
  assert.equal(state.messages.length, 1);
  assert.equal(el["profile-preview"].hidden, true);
  assert.equal(el["profile-draft-name"].value, "");
  assert.equal(el["profile-apply"].disabled, true);
  assert.match(el["profile-apply-status"].textContent, /빈 작성 양식/);
});

test("pending fill is single-shot and reports the applied snapshot if source changes afterward", async () => {
  const pending = deferred();
  const { el, state, fire, prepare } = setup({ sendMessage: message => message.type === "ZETA_PROFILE_EDITOR_INSPECT"
    ? Promise.resolve({ ok: true, target: destination() }) : pending.promise });
  await prepare();
  fire("profile-apply", "click"); fire("profile-apply", "click");
  assert.equal(state.messages.length, 2);
  assert.equal(el["profile-draft-description"].disabled, true);
  fire("prompt-target", "input", "이름: 수정된 이름");
  pending.resolve({ ok: true, applied: true, saved: false }); await settle();
  assert.equal(state.messages[1].draft.name, "서린");
  assert.match(el["profile-apply-status"].textContent, /요청 당시 미리보기/);
  assert.match(el["profile-apply-status"].textContent, /바꾼 작성 내용은 적용하지 않았습니다/);
});

test("unconfirmed apply results do not claim success and an explicit retry reacquires a target", async () => {
  const { el, state, fire, prepare } = setup({ sendMessage: message => Promise.resolve(message.type === "ZETA_PROFILE_EDITOR_INSPECT"
    ? { ok: true, target: destination() } : { ok: true }) });
  await prepare(); fire("profile-apply", "click"); await settle();
  assert.match(el["profile-apply-status"].textContent, /결과를 확인하지 못했습니다/);
  fire("profile-apply", "click"); await settle();
  assert.equal(state.messages.length, 3);
  assert.equal(state.messages[2].type, "ZETA_PROFILE_EDITOR_OPEN");
});

test("missing modules disable transfer without accessing Chrome or network", async () => {
  const { el, state, fire } = setup({ missingCore: true });
  fire("profile-prepare", "click"); await settle();
  assert.equal(el["profile-prepare"].disabled, true);
  assert.equal(el["profile-apply"].disabled, true);
  assert.equal(state.messages.length, 0);
});

test("one apply click opens the editor and fills only character and appearance after local validation", async () => {
  const h = setup();
  h.fire("prompt-target", "input", "이름: 은하\n역할: 기록관\n성격: 신중함");
  h.fire("prompt-appearance", "input", "검은 단발과 회색 외투");
  h.fire("prompt-scene", "input", "절대로 전송하지 않을 촬영 장면".repeat(4000));
  h.fire("prompt-constraints", "input", "절대로 전송하지 않을 이미지 조건".repeat(4000));
  assert.equal(h.el["profile-apply"].disabled, false);
  assert.equal(h.state.messages.length, 0);
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.messages.map(message => message.type), ["ZETA_PROFILE_EDITOR_OPEN", "ZETA_PROFILE_EDITOR_APPLY"]);
  assert.deepEqual(h.state.messages[1].draft, { name: "은하", description: "[역할·성격·관계]\n역할: 기록관\n성격: 신중함\n\n[외형·특성]\n검은 단발과 회색 외투" });
  assert.ok(h.el["prompt-scene"].value.length > 40000);
  assert.equal(h.el["profile-preview"].hidden, false);
  assert.match(h.el["profile-apply-status"].textContent, /입력칸에 채웠습니다/);
});

test("image-only field changes preserve the prepared target and manual profile preview", async () => {
  const h = setup(); await h.prepare();
  h.fire("profile-draft-description", "input", "사용자가 따로 편집한 프로필 설명");
  h.fire("prompt-scene", "input", "야외 촬영 장면");
  h.fire("prompt-constraints", "input", "텍스트 로고 제외");
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.messages.map(message => message.type), ["ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_APPLY"]);
  assert.equal(h.state.messages[1].draft.description, "사용자가 따로 편집한 프로필 설명");
});

test("over-limit one-click preview is editable and never opens a Zeta page until corrected", async () => {
  const h = setup();
  h.fire("prompt-target", "input", "역할: " + "보존할 설정".repeat(300));
  h.fire("profile-apply", "click"); await settle();
  assert.equal(h.state.messages.length, 0);
  assert.equal(h.el["profile-preview"].hidden, false);
  assert.ok(h.el["profile-draft-description"].value.length > 1000);
  assert.match(h.el["profile-apply-status"].textContent, /1,000자/);
  h.fire("profile-draft-description", "input", "사용자가 정리한 짧은 설명");
  h.fire("profile-apply", "click"); await settle();
  assert.equal(h.state.messages[1].draft.description, "사용자가 정리한 짧은 설명");
});

test("an editor with narrower limits is opened but never filled with over-limit data", async () => {
  const h = setup({ sendMessage: () => ({ ok: true, target: { ...destination(), descriptionMaxLength: 5 } }) });
  h.fire("prompt-target", "input", "차분하고 신중한 기록관");
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.messages.map(message => message.type), ["ZETA_PROFILE_EDITOR_OPEN"]);
  assert.match(h.el["profile-apply-status"].textContent, /설명 한도는 5자/);
  assert.match(h.el["profile-draft-description"].value, /기록관/);
});

test("opening is single-shot and input changes before it completes prevent a stale fill", async () => {
  for (const change of ["source", "preview", "silent-source", "silent-preview"]) {
    const opening = deferred(), h = setup({ sendMessage: () => opening.promise });
    h.fire("prompt-target", "input", "이름: 시작\n역할: 기록관");
    h.fire("profile-apply", "click"); h.fire("profile-apply", "click");
    assert.equal(h.state.messages.length, 1);
    assert.equal(h.profileUI.isApplying(), true);
    assert.equal(h.el["profile-draft-name"].disabled, true);
    if (change === "source") h.fire("prompt-target", "input", "이름: 바뀐 인물\n역할: 항해사");
    if (change === "preview") h.fire("profile-draft-description", "input", "열리는 동안 수정한 설명");
    if (change === "silent-source") h.el["prompt-target"].value = "이름: 다른 인물\n역할: 교사";
    if (change === "silent-preview") h.el["profile-draft-name"].value = "바뀐 미리보기 이름";
    opening.resolve({ ok: true, target: destination() }); await settle();
    assert.equal(h.state.messages.length, 1, change);
    assert.equal(h.profileUI.isApplying(), false);
    assert.match(h.el["profile-apply-status"].textContent, /바뀌어 입력하지 않았습니다/);
  }
});

test("legacy generated image sections are removed from restored previews without losing manual edits", async () => {
  const original = "[역할·성격·관계]\n사용자가 편집한 성격\n\n[장면·구도]\n야경의 전신 구도\n\n[유지 조건]\n로고 제외\n\n[추가 메모]\n반드시 보존할 직접 메모";
  for (const early of [true, false]) {
    const h = setup(early ? { initialPreview: { name: "직접 고친 이름", description: original } } : {});
    if (!early) assert.equal(h.profileUI.restoreDraft({ name: "직접 고친 이름", description: original, visible: true }), true);
    assert.equal(h.state.messages.length, 0, "restore never opens a page or submits anything");
    assert.equal(h.el["profile-draft-name"].value, "직접 고친 이름");
    assert.match(h.el["profile-draft-description"].value, /사용자가 편집한 성격/);
    assert.match(h.el["profile-draft-description"].value, /반드시 보존할 직접 메모/);
    assert.ok(!h.el["profile-draft-description"].value.includes("야경"));
    assert.ok(!h.el["profile-draft-description"].value.includes("로고 제외"));
    h.fire("profile-apply", "click"); await settle();
    assert.equal(h.state.messages[1].draft.name, "직접 고친 이름");
    assert.equal(h.state.messages[1].draft.description, h.el["profile-draft-description"].value.trim());
  }
});

test("scene and constraints alone do not create a profile or trigger navigation", async () => {
  const h = setup();
  h.fire("prompt-scene", "input", "촬영 장면"); h.fire("prompt-constraints", "input", "금지할 이미지 요소");
  assert.equal(h.el["profile-apply"].disabled, true);
  h.fire("profile-apply", "click"); await settle();
  assert.equal(h.state.messages.length, 0);
});

test("different plots, unknown rooms or manual drafts always prompt without copying a name or sending data on cancel", async () => {
  for (const [sourcePlotId, plotId, warning] of [
    ["work-a", "work-b", /다른 작품/], ["work-a", undefined, /확인할 수 없습니다/], ["", "work-a", /확인할 수 없습니다/]
  ]) {
    for (const inspect of [true, false]) {
      const h = setup({ sourcePlotId, sendMessage: () => ({ ok: true, target: { ...destination(), plotId } }) });
      if (inspect) await h.prepare("항구의 기록관");
      else h.fire("prompt-target", "input", "항구의 기록관");
      h.fire("profile-apply", "click"); await settle();
      assert.equal(h.el["profile-draft-name"].value, "", "another plot's name must not enter the local draft");
      assert.equal(h.el["profile-confirmation"].hidden, false);
      assert.match(h.el["profile-confirm-detail"].textContent, /2번째 탭.*기존 이름.*125자/);
      assert.match(h.el["profile-apply-status"].textContent, warning);
      assert.equal(h.state.messages.length, 1);
      assert.equal(h.state.messages[0].draft, undefined);
      assert.equal(h.state.messages[0].sourcePlotId, sourcePlotId || undefined);
      h.fire("profile-confirm-cancel", "click"); await settle();
      assert.match(h.el["profile-apply-status"].textContent, /취소/);
      assert.equal(h.el["profile-confirmation"].hidden, true);
      assert.equal(h.el["profile-confirm-detail"].textContent, "");
      assert.equal(h.profileUI.isApplying(), false);
      h.fire("profile-confirm-write", "click"); await settle();
      assert.equal(h.state.messages.length, 1);
    }
  }
});

test("explicit confirmation sends only the final character snapshot once, never save or select", async () => {
  const h = setup({ sourcePlotId: "work-b" });
  await h.prepare();
  h.fire("profile-draft-description", "input", "확인한 프로필 설명");
  h.fire("profile-apply", "click"); await settle();
  assert.equal(h.state.messages.length, 1);
  h.fire("profile-confirm-write", "click"); h.fire("profile-confirm-write", "click"); await settle();
  assert.equal(h.state.messages.length, 2);
  assert.deepEqual(h.state.messages.at(-1), { type: "ZETA_PROFILE_EDITOR_APPLY", token: "prepared-editor-1",
    confirmed: true, draft: { name: "서린", description: "확인한 프로필 설명" } });
  assert.equal(h.el["profile-confirmation"].hidden, true);
  assert.match(h.el["profile-apply-status"].textContent, /저장·선택 버튼은 누르지 않았습니다/);
});

test("a changed plot, text or preview invalidates even an accepted pending confirmation", async () => {
  for (const change of ["plot", "prompt", "preview", "input"]) {
    const h = setup({ sourcePlotId: "work-b" });
    h.fire("prompt-target", "input", "이름: 달");
    h.fire("profile-apply", "click"); await settle();
    assert.equal(h.el["profile-confirmation"].hidden, false);
    if (change === "plot") h.state.sourcePlotId = "work-a";
    if (change === "prompt") h.el["prompt-target"].value = "이름: 별";
    if (change === "preview") h.el["profile-draft-name"].value = "다른 이름";
    if (change === "input") h.fire("prompt-target", "input", "새로운 자료");
    h.fire("profile-confirm-write", "click"); await settle();
    assert.equal(h.state.messages.length, 1, change);
    assert.equal(h.el["profile-confirmation"].hidden, true);
    assert.match(h.el["profile-apply-status"].textContent, /바뀌어 입력하지 않았습니다/);
  }
});
