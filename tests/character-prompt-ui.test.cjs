"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../extension/src/character-prompt-core.js");
const Recommendation = require("../extension/src/character-recommendation-core.js");
const Design = require("../extension/src/character-design-core.js");
const Export = require("../extension/src/character-prompt-export-core.js");
const Traits = require("../extension/src/character-traits-core.js");
const DraftStore = require("../extension/src/character-draft-store.js");
const html = fs.readFileSync(path.join(__dirname, "../extension/options.html"), "utf8");
const script = fs.readFileSync(path.join(__dirname, "../extension/src/character-prompt-ui.js"), "utf8");
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); };

class Element {
  constructor(id) {
    this.id = id; this.value = ""; this.textContent = ""; this.disabled = false; this.hidden = false;
    this.listeners = {}; this.attributes = {}; this.classes = new Set(); this.children = []; this.dataset = {};
    this.classList = { toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name) };
  }
  addEventListener(type, callback) { (this.listeners[type] ??= []).push(callback); }
  dispatchEvent(event) { for (const callback of this.listeners[event.type] || []) callback(event); return true; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  replaceChildren(...children) { this.children = children; }
  focus() { this.focused = true; }
  select() { this.selected = true; }
  set innerHTML(_) { throw new Error("User input must never be interpreted as HTML"); }
}

function setup({ clipboardFailure = false, core = Core, recommendation = Recommendation, design = Design, designService, profile = false,
  download, exportCore = Export, contextStore, draftStore, hash = "", workspace = false } = {}) {
  const el = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element(id)]));
  for (const [, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)) el[id].hidden = true;
  for (const [, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bdisabled\b[^>]*>/g)) el[id].disabled = true;
  for (const [, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bchecked\b[^>]*>/g)) el[id].checked = true;
  el["image-prompt"].disabled = false; // Normal tests model options.js after its settings load.
  el["workflow-mode"].value = "image";
  if (el["design-count"]) el["design-count"].value = "3";
  if (el["design-creativity"]) el["design-creativity"].value = "balanced";
  if (designService) for (const id of ["recommend-design-api", "cancel-design-api", "design-api-status", "design-api-fallback"]) el[id] ??= new Element(id);
  const windowListeners = {};
  const state = { copied: [], paidSubmissions: 0, inputEvents: 0, imageImports: [], downloads: [], blobs: [], revoked: [], workspaceModes: [], workspaceOpens: [] };
  el["generation-form"].addEventListener("submit", () => { state.paidSubmissions++; });
  el["image-prompt"].addEventListener("input", () => { state.inputEvents++; });
  const context = {
    ZetaCharacterPromptCore: core,
    ZetaCharacterRecommendationCore: recommendation,
    ZetaCharacterDesignCore: design,
    ZetaCharacterLorebooks: require("../extension/src/character-lorebooks.js"),
    ZetaCharacterProfileCore: require("../extension/src/character-profile-core.js"),
    ZetaCharacterPromptExportCore: exportCore,
    ZetaCharacterTraitsCore: Traits,
    ZetaCharacterDesignService: designService,
    ZetaCharacterContextStore: contextStore,
    ZetaCharacterDraftStore: draftStore,
    ZetaCharacterWorkspaceUI: workspace ? {
      syncWorkflow(mode) { state.workspaceModes.push(mode); },
      open(panel) { state.workspaceOpens.push(panel); }
    } : undefined,
    location: { hash },
    ZetaImageReferenceUI: { importProfileImages: (images, selectedUrl, options) => state.imageImports.push({ images, selectedUrl, options }) },
    document: { getElementById: id => el[id], createElement: tag => new Element(tag) },
    URL: class TestURL extends URL {
      static createObjectURL(blob) { const url = `blob:export-${state.blobs.length}`; state.blobs.push({ url, blob }); return url; }
      static revokeObjectURL(url) { state.revoked.push(url); }
    },
    Blob,
    AbortController,
    addEventListener(type, listener) { (windowListeners[type] ??= []).push(listener); },
    navigator: { clipboard: { async writeText(text) {
      if (clipboardFailure) throw new Error("Clipboard not permitted");
      state.copied.push(text);
    } } },
    Event: class Event { constructor(type, options = {}) { this.type = type; Object.assign(this, options); } },
    fetch() { throw new Error("Local mode must never call an API"); }
    // No keys or storage exist in this context. Optional Chrome only accepts a local download.
  };
  if (download) context.chrome = {
    runtime: { getManifest: () => ({ version: "0.23.0" }) },
    downloads: { download: options => { state.downloads.push(options); return download(options); } },
    get storage() { throw new Error("Character file export must not access browser storage"); }
  };
  if (profile) {
    state.profileMessages = [];
    context.ZetaCharacterProfileCore = require("../extension/src/character-profile-core.js");
    context.chrome ??= {};
    context.chrome.runtime ??= {};
    context.chrome.runtime.sendMessage = async message => {
      state.profileMessages.push(structuredClone(message));
      return ["ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_OPEN"].includes(message.type) ? { ok: true, target: {
        token: "prepared-editor-1", tabId: 5, label: "제타 대화 프로필", name: "기존 이름",
        descriptionChars: 125, nameMaxLength: 30, descriptionMaxLength: 1000
      } } : { ok: true, applied: true, saved: false };
    };
  }
  vm.runInNewContext(script, context, { filename: "character-prompt-ui.js" });
  if (profile) vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/src/character-profile-ui.js"), "utf8"), context);
  const registerTraits = node => {
    if (node.id.startsWith("trait-")) el[node.id] = node;
    for (const child of node.children) registerTraits(child);
  };
  if (el["character-traits-groups"]) registerTraits(el["character-traits-groups"]);
  function fire(id, type, value) {
    if (value !== undefined) el[id].value = value;
    el[id].dispatchEvent({ type, preventDefault() {} });
  }
  function build(concept = "마법이 금지된 도시의 기록관") {
    fire("workflow-mode", "change", "prompt");
    fire("prompt-concept", "input", concept);
    fire("prompt-target", "input", "별빛을 연구하는 기록관. 차분하고 책임감이 강하다.");
    fire("local-prompt-form", "submit");
  }
  return { el, state, fire, build, importContext: value => context.ZetaCharacterPromptUI.importContext(value),
    getFields: () => context.ZetaCharacterPromptUI.getFields(),
    flushDraft: () => context.ZetaCharacterPromptUI.flushDraft(),
    clearOutput: id => context.ZetaCharacterPromptUI.clearOutput(id),
    canClearOutput: id => context.ZetaCharacterPromptUI.canClearOutput(id),
    pagehide: () => { for (const listener of windowListeners.pagehide || []) listener(); } };
}

test("local prompt generation works without Chrome, credentials or provider permission", () => {
  const { el, state, build } = setup();
  el["image-prompt"].disabled = true; // The independent API settings screen may still be loading.
  build();
  assert.equal(el["image-workflow"].hidden, true);
  assert.equal(el["prompt-workflow"].hidden, false);
  assert.equal(el["local-prompt-result"].hidden, false);
  assert.match(el["local-prompt-output"].value, /마법이 금지된 도시의 기록관/);
  assert.equal(el["copy-local-prompt"].disabled, false);
  assert.equal(state.paidSubmissions, 0);
});

test("pre-generation budget predicts the exact local recommendation without changing inputs or generating output", () => {
  const h = setup();
  h.fire("prompt-concept", "input", "마법이 없는 항구 도시");
  h.fire("prompt-target", "input", "차분한 성인 기록관");
  const before = currentDesignFields(h);
  const suggested = Recommendation.recommend(before, { variant: 0, sources: [] });
  const recommendation = Object.fromEntries(["appearance", "personality", "ability"].map(key => [key, suggested[key]]));
  const expected = Core.analyzeCharacterPrompt(before, { recommendation, sources: [] });
  assert.equal(h.el["prompt-budget-total"].textContent, `총 ${expected.totalChars.toLocaleString("ko-KR")} / 15,000자 · ${expected.remainingChars.toLocaleString("ko-KR")}자 남음`);
  assert.match(h.el["prompt-budget-note"].textContent, /로컬 추천을 포함해 미리 계산/);
  assert.equal(h.el["prompt-budget-details"].hidden, false);
  const sum = h.el["prompt-budget-parts"].children.reduce((n, row) => n + Number(row.textContent.match(/: ([\d,]+)자$/)[1].replaceAll(",", "")), 0);
  assert.equal(sum, expected.totalChars);
  for (const key of ["appearance", "personality", "ability"]) assert.equal(h.el[`recommendation-${key}`].value, "");
  assert.equal(h.el["local-prompt-output"].value, "");
  assert.deepEqual(currentDesignFields(h), before);
  assert.equal(h.state.downloads.length, 0); assert.equal(h.state.paidSubmissions, 0);
  h.fire("local-prompt-form", "submit");
  assert.equal(h.el["local-prompt-output"].value, expected.prompt);
  assert.equal(h.el["local-prompt-output"].value.length, expected.totalChars);
});

test("15001 chars warns but still generates, copies and exports unchanged; 15000 clears the warning", async () => {
  const seed = { concept: "가", target: "성인 기록관" };
  const suggested = Recommendation.recommend(seed, { variant: 0, sources: [] });
  const recommendation = Object.fromEntries(["appearance", "personality", "ability"].map(key => [key, suggested[key]]));
  const seedBudget = Core.analyzeCharacterPrompt(seed, { recommendation });
  const concept = "가".repeat(15001 - seedBudget.totalChars + 1);
  const h = setup({ download: async () => 1 });
  h.fire("prompt-concept", "input", concept); h.fire("prompt-target", "input", seed.target);
  assert.equal(h.el["prompt-budget-total"].textContent, "총 15,001 / 15,000자 · 1자 초과");
  assert.equal(h.el["prompt-budget-total"].classes.has("error"), true);
  const before = currentDesignFields(h);
  h.fire("local-prompt-form", "submit");
  assert.deepEqual(currentDesignFields(h), before);
  const output = h.el["local-prompt-output"].value;
  assert.equal(output.length, 15001);
  assert.ok(output.includes(concept));
  assert.equal(h.el["local-prompt-count"].classes.has("error"), true);
  assert.match(h.el["local-prompt-count"].textContent, /1자 초과.*복사·저장 가능/);
  assert.equal(h.el["copy-local-prompt"].disabled, false);
  h.fire("copy-local-prompt", "click"); await settle();
  assert.deepEqual(h.state.copied, [output]);
  assert.equal(h.el["local-prompt-count"].classes.has("error"), true, "copy success must not hide the warning");
  h.fire("export-character-txt", "click"); await settle();
  h.fire("export-character-json", "click"); await settle();
  assert.equal(h.state.downloads.length, 2);
  assert.equal(await h.state.blobs[0].blob.text(), output);
  assert.equal(JSON.parse(await h.state.blobs[1].blob.text()).imagePrompt, output);
  h.fire("apply-local-prompt", "click");
  assert.equal(h.el["image-prompt"].value, output);
  assert.equal(h.state.paidSubmissions, 0);
  h.fire("prompt-concept", "input", concept.slice(1));
  assert.equal(h.el["prompt-budget-total"].textContent, "총 15,000 / 15,000자 · 0자 남음");
  h.fire("local-prompt-form", "submit");
  assert.equal(h.el["local-prompt-output"].value.length, 15000);
  assert.equal(h.el["local-prompt-count"].classes.has("error"), false);
  assert.equal(h.el["prompt-budget-total"].classes.has("error"), false);
  assert.ok(h.el["local-prompt-output"].value.includes(concept.slice(1)));
});

test("invalid fields and stale edited recommendations show an uncomputed reason rather than a false zero total", () => {
  const h = setup(); h.build();
  h.fire("recommendation-personality", "input", "사용자가 직접 편집한 차분한 성격");
  h.fire("prompt-target", "input", "인내심이 강한 지도 제작자");
  assert.equal(h.el["prompt-budget-total"].textContent, "총 글자 수 계산 대기");
  assert.match(h.el["prompt-budget-note"].textContent, /편집한 추천.*유지/);
  assert.equal(h.el["prompt-budget-details"].hidden, true);
  assert.equal(h.el["recommendation-personality"].value, "사용자가 직접 편집한 차분한 성격");
  h.fire("keep-recommendation", "click");
  assert.match(h.el["prompt-budget-total"].textContent, /^총 [\d,]+ \/ 15,000자/);
  h.fire("recommendation-ability", "input", "가".repeat(601));
  assert.equal(h.el["prompt-budget-total"].textContent, "총 글자 수 계산 대기");
  assert.match(h.el["prompt-budget-note"].textContent, /600/);
  assert.equal(h.el["recommendation-ability"].value.length, 601);
});

test("applying a prompt updates the image input and mode without submitting a paid request", () => {
  const { el, state, fire, build } = setup({ workspace: true });
  build();
  fire("apply-local-prompt", "click");
  assert.equal(el["image-prompt"].value, el["local-prompt-output"].value);
  assert.equal(el["workflow-mode"].value, "image");
  assert.equal(el["image-workflow"].hidden, false);
  assert.equal(el["prompt-workflow"].hidden, true);
  assert.equal(state.inputEvents, 1);
  assert.equal(state.paidSubmissions, 0);
  assert.equal(state.workspaceModes.at(-1), "image");
  assert.equal(state.workspaceOpens.at(-1), "image");
  assert.match(el["workflow-status"].textContent, /생성 버튼을 별도로/);
});

test("existing image text is preserved until an explicitly labeled replacement action", () => {
  const { el, fire, build } = setup();
  fire("image-prompt", "input", "이미 작성한 요청문");
  build();
  assert.equal(el["image-prompt"].value, "이미 작성한 요청문");
  assert.equal(el["apply-local-prompt"].textContent, "기존 API 이미지 요청문 교체");
  fire("apply-local-prompt", "click");
  assert.notEqual(el["image-prompt"].value, "이미 작성한 요청문");
});

test("clipboard success copies the exact generated text", async () => {
  const { el, state, fire, build } = setup();
  build("<img src=x onerror=alert(1)>가 쓰인 책을 든 기록관");
  fire("copy-local-prompt", "click");
  await settle();
  assert.deepEqual(state.copied, [el["local-prompt-output"].value]);
  assert.match(el["local-prompt-status"].textContent, /복사했습니다/);
});

test("clipboard failure selects the result and gives a manual-copy route", async () => {
  const { el, state, fire, build } = setup({ clipboardFailure: true });
  build();
  fire("copy-local-prompt", "click");
  await settle();
  assert.equal(el["local-prompt-output"].focused, true);
  assert.equal(el["local-prompt-output"].selected, true);
  assert.match(el["local-prompt-status"].textContent, /Ctrl\+C/);
  assert.deepEqual(state.copied, []);
});

test("character exports start only on explicit clicks and contain exact generated text and portable JSON", async () => {
  const h = setup({ download: async () => 51 });
  h.build();
  assert.equal(h.state.downloads.length, 0);
  assert.equal(h.el["export-character-txt"].disabled, false);
  assert.equal(h.el["export-character-json"].disabled, false);
  h.fire("export-character-txt", "click");
  assert.equal(h.el["export-character-json"].disabled, true);
  await settle();
  assert.equal(h.state.downloads.length, 1);
  assert.equal(await h.state.blobs[0].blob.text(), h.el["local-prompt-output"].value);
  assert.equal(h.state.blobs[0].blob.type, "text/plain;charset=utf-8");
  assert.equal(h.state.downloads[0].saveAs, false);
  assert.equal(h.state.downloads[0].conflictAction, "uniquify");
  assert.match(h.state.downloads[0].filename, /^ZetaWebProgram\/characters\/zeta-character-[0-9TZ-]+\.txt$/);
  assert.deepEqual(h.state.revoked, ["blob:export-0"]);
  assert.match(h.el["local-prompt-status"].textContent, /다운로드를 시작했습니다/);
  h.fire("export-character-json", "click");
  await settle();
  const document = JSON.parse(await h.state.blobs[1].blob.text());
  assert.equal(document.fields.target, h.el["prompt-target"].value);
  assert.equal(document.recommendation.ability, h.el["recommendation-ability"].value);
  assert.equal(document.imagePrompt, h.el["local-prompt-output"].value);
  assert.equal(document.extensionVersion, "0.23.0");
  assert.equal(document.selectedDesign, null);
  assert.equal(h.state.paidSubmissions, 0);
  assert.deepEqual(h.state.revoked, ["blob:export-0", "blob:export-1"]);
});

test("changed inputs and edited recommendations disable both exports until regeneration", async () => {
  for (const field of ["prompt-target", "prompt-worldbook", "recommendation-ability"]) {
    const h = setup({ download: async () => 52 });
    h.build();
    h.fire(field, "input", "바뀐 내용");
    assert.equal(h.el["export-character-txt"].disabled, true);
    assert.equal(h.el["export-character-json"].disabled, true);
    h.fire("export-character-txt", "click"); h.fire("export-character-json", "click");
    await settle();
    assert.equal(h.state.downloads.length, 0);
    h.fire("local-prompt-form", "submit");
    assert.equal(h.el["export-character-json"].disabled, false);
  }
});

test("missing download support or export module leaves copy and image apply available", () => {
  for (const settings of [{}, { download: async () => 1, exportCore: null }]) {
    const h = setup(settings); h.build();
    assert.equal(h.el["export-character-txt"].disabled, true);
    assert.equal(h.el["export-character-json"].disabled, true);
    assert.equal(h.el["copy-local-prompt"].disabled, false);
    assert.equal(h.el["apply-local-prompt"].disabled, false);
  }
});

test("a malformed generator result never starts a download or reports file success", async () => {
  const h = setup({ core: { ...Core, buildCharacterPrompt: () => "현재 입력과 무관한 결과" }, download: async () => 1 });
  h.build(); h.fire("export-character-json", "click"); await settle();
  assert.equal(h.state.downloads.length, 0);
  assert.equal(h.state.blobs.length, 0);
  assert.match(h.el["local-prompt-status"].textContent, /프롬프트를 다시 생성/);
  assert.equal(h.el["local-prompt-status"].classes.has("error"), true);
});

test("failed or invalid download results report failure, release URLs and permit retry", async () => {
  for (const download of [async () => { throw new Error("TOKEN-SHOULD-NOT-BE-PRINTED"); }, async () => undefined]) {
    const h = setup({ download }); h.build(); h.fire("export-character-json", "click");
    await settle();
    assert.match(h.el["local-prompt-status"].textContent, /시작하지 못했습니다/);
    assert.equal(h.el["local-prompt-status"].textContent.includes("TOKEN"), false);
    assert.equal(h.el["local-prompt-status"].classes.has("error"), true);
    assert.deepEqual(h.state.revoked, ["blob:export-0"]);
    assert.equal(h.el["export-character-json"].disabled, false);
    h.fire("export-character-json", "click"); await settle();
    assert.equal(h.state.downloads.length, 2);
  }
});

test("in-flight export locks duplicate clicks and late completion does not overwrite newer input status", async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const h = setup({ download: () => pending }); h.build();
  h.fire("export-character-txt", "click"); h.fire("export-character-json", "click");
  assert.equal(h.state.downloads.length, 1);
  const clickedText = h.el["local-prompt-output"].value;
  h.fire("prompt-target", "input", "변경한 캐릭터");
  const changedStatus = h.el["local-prompt-status"].textContent;
  resolve(53); await settle();
  assert.equal(await h.state.blobs[0].blob.text(), clickedText);
  assert.equal(h.el["local-prompt-status"].textContent, changedStatus);
  assert.equal(h.el["export-character-json"].disabled, true);
  assert.deepEqual(h.state.revoked, ["blob:export-0"]);
});

test("closing the page releases pending export URLs and suppresses late success", async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const h = setup({ download: () => pending }); h.build(); h.fire("export-character-json", "click");
  h.pagehide();
  const status = h.el["local-prompt-status"].textContent;
  assert.deepEqual(h.state.revoked, ["blob:export-0"]);
  assert.equal(h.el["export-character-json"].disabled, true);
  resolve(54); await settle();
  assert.equal(h.el["local-prompt-status"].textContent, status);
  assert.deepEqual(h.state.revoked, ["blob:export-0"]);
});

test("input changes visibly mark a stale result and prevent copying or applying it", async () => {
  const { el, state, fire, build } = setup();
  build();
  const oldOutput = el["local-prompt-output"].value;
  fire("prompt-worldbook", "input", "현대 기술은 존재하지 않는다.");
  assert.match(el["local-prompt-status"].textContent, /이전 입력 기준/);
  assert.equal(el["local-prompt-output"].value, oldOutput);
  assert.equal(el["copy-local-prompt"].disabled, true);
  assert.equal(el["apply-local-prompt"].disabled, true);
  fire("copy-local-prompt", "click");
  fire("apply-local-prompt", "click");
  await settle();
  assert.equal(el["image-prompt"].value, "");
  assert.deepEqual(state.copied, []);
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-output"].value, /현대 기술은 존재하지 않는다/);
  assert.equal(el["copy-local-prompt"].disabled, false);
});

test("source storage boundary stays intact and is rejected without silently truncating it", () => {
  const { el, fire, build } = setup();
  const input = "설".repeat(40001);
  build(input);
  assert.equal(el["prompt-concept"].value, input);
  assert.match(el["local-prompt-status"].textContent, /한도|40,000/);
  assert.match(el["prompt-concept-count"].textContent, /40,001.*한도 초과/);
  assert.equal(el["local-prompt-result"].hidden, true);
  assert.equal(el["apply-local-prompt"].disabled, true);
  const conceptTag = html.match(/<textarea\b[^>]*id="prompt-concept"[^>]*>/)[0];
  assert.equal(conceptTag.includes("maxlength"), false);
  fire("prompt-concept", "input", "");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-status"].textContent, /하나 이상/);
});

test("active image requests keep their cancel control visible by blocking workflow switches", () => {
  const { el, fire, state } = setup({ workspace: true });
  el["generation-form"].attributes["aria-busy"] = "true";
  el["cancel-request"].disabled = false;
  fire("workflow-mode", "change", "prompt");
  assert.equal(el["workflow-mode"].value, "image");
  assert.equal(el["image-workflow"].hidden, false);
  assert.equal(el["prompt-workflow"].hidden, true);
  assert.match(el["workflow-status"].textContent, /완료하거나 취소/);
  assert.equal(state.workspaceModes.at(-1), "image", "navigation follows the accepted mode, not the rejected selection");
});

test("applying waits for the image screen to be available and preserves existing content", () => {
  const { el, state, fire, build } = setup();
  build();
  el["image-prompt"].value = "보존할 요청문";
  el["image-prompt"].disabled = true;
  fire("apply-local-prompt", "click");
  assert.equal(el["image-prompt"].value, "보존할 요청문");
  assert.equal(el["workflow-mode"].value, "prompt");
  assert.match(el["local-prompt-status"].textContent, /작업이 끝난 뒤/);
  assert.equal(state.paidSubmissions, 0);
});

test("a missing local module reports a recoverable load error without affecting API controls", () => {
  const { el, fire } = setup({ core: null });
  assert.equal(el["build-local-prompt"].disabled, true);
  fire("workflow-mode", "change", "prompt");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-status"].textContent, /프롬프트 모듈/);
  assert.equal(el["local-prompt-result"].hidden, true);
});

function importedContext(overrides = {}) {
  return { fields: { episode: "항구에서 기록관을 만난다.", concept: "불러온 도시", worldbook: "기계 없는 세계", character: "기존 상대: 은빛 눈" },
    sources: [{ label: "캐릭터 프로필", url: "https://zeta-ai.io/ko/plots/12345678-1234-4123-8123-123456789abc/profile" }],
    warnings: ["읽은 시점의 공개 설정입니다."], createdAt: 1796490000000, ...overrides, fields: { episode: "항구에서 기록관을 만난다.", concept: "불러온 도시", worldbook: "기계 없는 세계", character: "기존 상대: 은빛 눈", ...overrides.fields } };
}

test("settings import fills reference fields and opens prompt mode without generating or charging", () => {
  const { el, state, importContext } = setup();
  const data = importedContext();
  assert.equal(importContext(data), true);
  for (const [key, text] of Object.entries(data.fields)) assert.equal(el[`prompt-${key}`].value, text);
  assert.equal(el["workflow-mode"].value, "prompt");
  for (const [key, template] of Object.entries(Core.CHARACTER_TEMPLATES)) {
    assert.equal(el[`prompt-${key}`].value, template);
  }
  assert.equal(el["local-prompt-result"].hidden, true);
  assert.equal(el["character-import-sources"].children.length, 1);
  assert.match(el["character-import-time"].textContent, /읽은 시각/);
  assert.match(el["character-import-warnings"].textContent, /공개 설정/);
  assert.equal(state.paidSubmissions, 0);
  assert.deepEqual(state.copied, []);
});

test("a standalone link-only lorebook can generate a prompt without treating its URL as world text", () => {
  const { el, fire, importContext } = setup();
  const sources = [{ label: "설정집", url: "https://zeta-ai.io/ko/lorebooks/SF-world" }];
  const worldbook = `설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.\n설정집 1: ${sources[0].url}`;
  assert.equal(importContext(importedContext({ fields: { episode: "", concept: "", character: "", worldbook }, sources })), true);
  fire("prompt-target", "input", "차분한 성인 기록관");
  fire("local-prompt-form", "submit");
  assert.ok(el["local-prompt-output"].value.includes(sources[0].url));
  assert.match(el["recommendation-appearance"].value, /시대는 새로 확정하지 않는다/);
  assert.match(el["recommendation-warnings"].textContent, /세계관 본문이 없어/);
  assert.match(el["prompt-worldbook-count"].textContent, /본문 미수집/);
  assert.match(el["local-prompt-status"].textContent, /API는 링크 본문을 읽지 않습니다/);
  assert.equal(el["prompt-worldbook"].value, worldbook);
  assert.equal(el["copy-local-prompt"].disabled, false);
});

test("five lorebook texts stay local while all six source links survive final generation and image application", () => {
  const { el, state, fire, importContext } = setup();
  const sources = [...importedContext().sources, ...Array.from({ length: 5 }, (_, index) => ({
    label: `연결된 설정집 ${index + 1}`, url: `https://zeta-ai.io/ko/lorebooks/book-${index + 1}`
  }))];
  const worldbook = sources.slice(1).map((source, index) =>
    `[연결 설정집 ${index + 1}]\n출처: ${source.url}\n도시 규칙 ${index + 1}`).join("\n\n");
  const data = importedContext({ sources, fields: { ...importedContext().fields, worldbook } });
  assert.equal(importContext(data), true);
  assert.equal(el["prompt-worldbook"].value, worldbook);
  assert.equal(el["character-import-sources"].children.length, 6);
  for (const [index, source] of sources.entries()) assert.equal(el["character-import-sources"].children[index].href, source.url);
  fire("prompt-target", "input", "차분한 성인 기록관");
  fire("local-prompt-form", "submit");
  const output = el["local-prompt-output"].value;
  assert.equal(output.includes(worldbook), false);
  assert.equal(output.includes("도시 규칙 1"), false);
  assert.equal(el["prompt-worldbook"].value, worldbook);
  assert.match(el["prompt-worldbook-count"].textContent, /설정집 5개 링크만/);
  const references = output.slice(output.indexOf("[참고 설정 링크]\n"));
  assert.ok(references.includes(sources[0].url));
  for (const source of sources) assert.equal(output.split(source.url).length - 1, 1);
  fire("apply-local-prompt", "click");
  assert.equal(el["image-prompt"].value, output);
  assert.equal(state.paidSubmissions, 0);
});

for (const length of [13048, 40000]) test(`linked ${length}-character lorebook body stays local while all five URLs can be generated, copied and applied`, async () => {
  const { el, state, fire, importContext } = setup();
  const sources = [...importedContext().sources, ...Array.from({ length: 5 }, (_, index) => ({
    label: `연결된 설정집 ${index + 1}`, url: `https://zeta-ai.io/ko/lorebooks/book-${index + 1}`
  }))];
  const prefix = "기계 없는 세계\r\n마법은 없다. 🦊\n";
  const worldbook = prefix + "원".repeat(length - prefix.length);
  importContext(importedContext({ fields: { episode: "", concept: "", character: "", worldbook }, sources }));
  assert.equal(el["prompt-worldbook"].value, worldbook);
  assert.match(el["prompt-worldbook-count"].textContent, /본문 미수집 · 직접 입력한 텍스트는 유지/);
  assert.equal(el["prompt-worldbook-count"].textContent.includes("한도 초과"), false);
  fire("prompt-target", "input", "차분한 성인 기록관");
  fire("local-prompt-form", "submit");
  const output = el["local-prompt-output"].value;
  assert.ok(output.length > 0 && output.length <= 6000);
  assert.equal(output.includes(prefix), false);
  assert.equal(output.includes(worldbook), false);
  assert.equal(el["prompt-worldbook"].value, worldbook);
  assert.equal(el["recommendation-result"].hidden, false);
  for (const source of sources) assert.ok(output.includes(source.url));
  assert.match(el["local-prompt-status"].textContent, /설정집 5개 링크 포함/);
  assert.match(el["local-prompt-status"].textContent, /필수 규칙은 ‘유지·제외할 요소’/);
  fire("copy-local-prompt", "click");
  await settle();
  assert.deepEqual(state.copied, [output]);
  fire("apply-local-prompt", "click");
  assert.equal(el["image-prompt"].value, output);
  assert.equal(state.paidSubmissions, 0);
});

test("source overflow rejects the entire import instead of truncating links or overwriting drafts", () => {
  const { el, state, fire, importContext } = setup();
  fire("prompt-concept", "input", "보존할 세계관");
  fire("prompt-target", "input", "보존할 내 캐릭터");
  const sources = [...importedContext().sources, ...Array.from({ length: 6 }, (_, index) => ({
    label: `설정집 ${index + 1}`, url: `https://zeta-ai.io/ko/lorebooks/book-${index + 1}`
  }))];
  assert.throws(() => importContext(importedContext({ sources })), /최대 6개/);
  assert.equal(el["prompt-concept"].value, "보존할 세계관");
  assert.equal(el["prompt-target"].value, "보존할 내 캐릭터");
  assert.equal(el["character-import-pending"].hidden, true);
  assert.equal(state.imageImports.length, 0);
});

test("import adds only blank writing templates and preserves every existing target draft", () => {
  const { el, fire, importContext } = setup();
  const drafts = { target: "이름: 연우\n역할·직업: 기록관", appearance: "검은 머리", scene: "야외 도서관", constraints: "현대 장비 제외" };
  for (const [key, text] of Object.entries(drafts)) fire(`prompt-${key}`, "input", text);
  importContext(importedContext());
  for (const [key, text] of Object.entries(drafts)) assert.equal(el[`prompt-${key}`].value, text);
  assert.match(el["character-import-status"].textContent, /유지했습니다/);
});

test("a deferred or discarded import cannot insert templates until context is applied", () => {
  const { el, fire, importContext } = setup();
  fire("prompt-concept", "input", "직접 쓰던 자료");
  importContext(importedContext());
  for (const key of Object.keys(Core.CHARACTER_TEMPLATES)) assert.equal(el[`prompt-${key}`].value, "");
  fire("keep-current-context", "click");
  for (const key of Object.keys(Core.CHARACTER_TEMPLATES)) assert.equal(el[`prompt-${key}`].value, "");
  importContext(importedContext());
  fire("apply-imported-context", "click");
  for (const [key, template] of Object.entries(Core.CHARACTER_TEMPLATES)) assert.equal(el[`prompt-${key}`].value, template);
});

test("partial template answers reach recommendations and image prompt without empty labels or changing the form", () => {
  const { el, state, fire, importContext } = setup();
  importContext(importedContext());
  const target = el["prompt-target"].value.replace("역할·직업: ", "역할·직업: 성인 기록관");
  const appearance = el["prompt-appearance"].value.replace("머리·눈: ", "머리·눈: 검은 머리와 회색 눈");
  fire("prompt-target", "input", target);
  fire("prompt-appearance", "input", appearance);
  fire("local-prompt-form", "submit");
  const output = el["local-prompt-output"].value;
  assert.ok(output.includes("역할·직업: 성인 기록관"));
  assert.ok(output.includes("머리·눈: 검은 머리와 회색 눈"));
  assert.doesNotMatch(output, /이름:\s*\n|나이·성별:|소지품·특징:|장소·배경:|유지할 설정:/);
  assert.equal(el["prompt-target"].value, target);
  assert.equal(el["prompt-appearance"].value, appearance);
  fire("apply-local-prompt", "click");
  assert.equal(el["image-prompt"].value, output);
  assert.equal(state.paidSubmissions, 0);
});

test("reference-only imports cannot generate a final prompt until the new character is specified", () => {
  const { el, fire, importContext } = setup();
  importContext(importedContext());
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-status"].textContent, /만들 캐릭터의 역할·성격·관계/);
  assert.equal(el["local-prompt-result"].hidden, true);
  fire("prompt-target", "input", "기존 상대의 선배이자 은퇴한 기록관");
  fire("prompt-appearance", "input", "갈색 머리와 긴 코트");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-output"].value, /기존 상대의 선배이자 은퇴한 기록관/);
  assert.match(el["local-prompt-output"].value, /갈색 머리와 긴 코트/);
  fire("prompt-target", "input", "활동 중인 젊은 기록관");
  assert.equal(el["apply-local-prompt"].disabled, true);
  assert.match(el["local-prompt-status"].textContent, /이전 입력 기준/);
});

test("incoming context never overwrites reference drafts or desired traits without applying it", () => {
  const { el, fire, importContext } = setup();
  fire("prompt-concept", "input", "직접 쓰던 컨셉");
  fire("prompt-target", "input", "내가 만들 인물");
  fire("prompt-appearance", "input", "검은 머리");
  assert.equal(importContext(importedContext()), false);
  assert.equal(el["prompt-concept"].value, "직접 쓰던 컨셉");
  assert.equal(el["character-import-pending"].hidden, false);
  fire("apply-imported-context", "click");
  assert.equal(el["prompt-concept"].value, "불러온 도시");
  assert.equal(el["prompt-target"].value, "내가 만들 인물");
  assert.equal(el["prompt-appearance"].value, "검은 머리");
  assert.equal(el["character-import-pending"].hidden, true);
  importContext(importedContext({ fields: { concept: "또 다른 도시", worldbook: "", character: "" } }));
  fire("keep-current-context", "click");
  fire("apply-imported-context", "click");
  assert.equal(el["prompt-concept"].value, "불러온 도시");
});

test("active image requests defer imports and retain the visible cancel route", () => {
  const { el, fire, importContext } = setup();
  el["generation-form"].attributes["aria-busy"] = "true";
  el["cancel-request"].disabled = false;
  assert.equal(importContext(importedContext()), false);
  assert.equal(el["workflow-mode"].value, "image");
  assert.equal(el["image-workflow"].hidden, false);
  fire("apply-imported-context", "click");
  assert.equal(el["prompt-concept"].value, "");
  el["generation-form"].attributes["aria-busy"] = "false";
  fire("apply-imported-context", "click");
  assert.equal(el["prompt-concept"].value, "불러온 도시");
});

test("initial API settings loading does not delay a fresh local context import", () => {
  const { el, state, fire, importContext } = setup();
  el["generation-form"].attributes["aria-busy"] = "true";
  el["image-prompt"].disabled = true;
  el["cancel-request"].disabled = true;
  assert.equal(importContext(importedContext()), true);
  assert.equal(el["character-import-pending"].hidden, true);
  assert.equal(el["workflow-mode"].value, "prompt");
  assert.equal(el["prompt-concept"].value, "불러온 도시");
  fire("prompt-target", "input", "새로 만들 기록관");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-output"].value, /새로 만들 기록관/);
  assert.equal(state.paidSubmissions, 0);
  fire("apply-local-prompt", "click");
  assert.equal(el["image-prompt"].value, "");
  assert.match(el["local-prompt-status"].textContent, /준비하거나 요청/);
});

test("imported long source text stays intact and unsafe source links are not rendered", () => {
  const { el, fire, importContext } = setup();
  const text = "설".repeat(7000);
  importContext(importedContext({ fields: { concept: text, worldbook: "", character: "" }, sources: [
    { label: "공개", url: "https://zeta-ai.io/ko/plots/12345678-1234-4123-8123-123456789abc/profile" },
    { label: "실행", url: "javascript:alert(1)" }, { label: "다른 곳", url: "https://example.com" },
    { label: "인증", url: "https://key@zeta-ai.io/ko/plots/12345678-1234-4123-8123-123456789abc/profile" }
  ] }));
  assert.equal(el["prompt-concept"].value, text);
  assert.equal(el["character-import-sources"].children.length, 1);
  fire("prompt-target", "input", "내 인물");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-output"].value, new RegExp(text));
  assert.equal(el["local-prompt-result"].hidden, false);
  assert.equal(el["copy-local-prompt"].disabled, false);
  assert.throws(() => importContext({ fields: { concept: "wrong" } }), /형식/);
});

test("one final generation click creates and includes all recommendations without extra input or network", () => {
  const { el, state, fire, importContext } = setup();
  importContext(importedContext());
  fire("prompt-target", "input", "차분한 성인 남성 기록관");
  assert.equal(el["recommendation-result"].hidden, true);
  fire("local-prompt-form", "submit");
  assert.equal(el["recommendation-result"].hidden, false);
  for (const key of ["appearance", "personality", "ability"]) {
    const recommended = el[`recommendation-${key}`].value;
    assert.ok(recommended.trim());
    assert.ok(el["local-prompt-output"].value.includes(recommended.trim()));
  }
  assert.match(el["local-prompt-output"].value, /https:\/\/zeta-ai\.io\/ko\/plots\/12345678-1234-4123-8123-123456789abc\/profile/);
  assert.equal(state.paidSubmissions, 0);
  assert.deepEqual(state.copied, []);
});

test("editing a recommendation invalidates old output and the next generation keeps the exact edit", () => {
  const { el, fire, build } = setup();
  build();
  const edited = "책을 맨손으로 고치는 숙련. 초자연적인 능력은 없음.";
  fire("recommendation-ability", "input", edited);
  assert.equal(el["copy-local-prompt"].disabled, true);
  assert.equal(el["apply-local-prompt"].disabled, true);
  fire("local-prompt-form", "submit");
  assert.ok(el["local-prompt-output"].value.includes(edited));
  assert.equal(el["copy-local-prompt"].disabled, false);
});

test("automatic recommendations refresh for changed source settings without changing explicit target input", () => {
  const { el, fire, build } = setup();
  build();
  const target = el["prompt-target"].value;
  const firstAbility = el["recommendation-ability"].value;
  fire("prompt-worldbook", "input", "마법과 초능력은 존재하지 않는 현실. 사람은 훈련으로 기술을 익힌다.");
  assert.equal(el["recommendation-stale"].hidden, true);
  assert.match(el["recommendation-status"].textContent, /다시 만듭니다/);
  fire("local-prompt-form", "submit");
  assert.equal(el["prompt-target"].value, target);
  assert.equal(el["copy-local-prompt"].disabled, false);
  assert.ok(el["local-prompt-output"].value.includes(el["recommendation-ability"].value));
  assert.ok(firstAbility);
});

test("changed inputs preserve edited recommendations until the user explicitly keeps or replaces them", () => {
  const { el, fire, build } = setup();
  build();
  const edited = "실패를 숨기지 않는 솔직한 성격";
  fire("recommendation-personality", "input", edited);
  fire("prompt-target", "input", "자신감 있는 성인 지도 제작자");
  assert.equal(el["recommendation-stale"].hidden, false);
  const previous = el["local-prompt-output"].value;
  fire("local-prompt-form", "submit");
  assert.equal(el["local-prompt-output"].value, previous);
  assert.equal(el["recommendation-personality"].value, edited);
  assert.match(el["local-prompt-status"].textContent, /보존했습니다/);
  fire("keep-recommendation", "click");
  fire("local-prompt-form", "submit");
  assert.ok(el["local-prompt-output"].value.includes(edited));
  assert.ok(el["local-prompt-output"].value.includes("자신감 있는 성인 지도 제작자"));
  fire("prompt-target", "input", "꼼꼼한 성인 탐험가");
  fire("refresh-recommendation", "click");
  assert.notEqual(el["recommendation-personality"].value, edited);
  assert.equal(el["recommendation-stale"].hidden, true);
});

test("switching plot IDs with identical episodes isolates edits and links and supports explicit restoration", () => {
  const { el, fire, importContext } = setup();
  importContext(importedContext());
  fire("prompt-target", "input", "성인 기록관");
  fire("local-prompt-form", "submit");
  fire("recommendation-appearance", "input", "검증용 새 의상");
  const nextUrl = "https://zeta-ai.io/ko/plots/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/profile?fromRoom=true#top";
  importContext(importedContext({ sources: [{ label: "다른 공개 프로필", url: nextUrl }] }));
  fire("apply-imported-context", "click");
  assert.equal(el["local-prompt-result"].hidden, true);
  assert.equal(el["recommendation-appearance"].value, "");
  assert.equal(el["recommendation-stale"].hidden, true);
  fire("keep-recommendation", "click");
  fire("prompt-target", "input", "이번 작품의 대학생");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-output"].value, /aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\/profile/);
  assert.doesNotMatch(el["local-prompt-output"].value, /12345678-1234|fromRoom|#top|검증용 새 의상|성인 기록관/);
  fire("restore-previous-work", "click");
  assert.equal(el["recommendation-appearance"].value, "검증용 새 의상");
  assert.equal(el["prompt-target"].value, "성인 기록관");
});

test("long edited recommendations remain intact and cannot bypass the final prompt budget", () => {
  const { el, fire, build } = setup();
  build();
  const long = "능".repeat(601);
  fire("recommendation-ability", "input", long);
  fire("local-prompt-form", "submit");
  assert.equal(el["recommendation-ability"].value, long);
  assert.match(el["local-prompt-status"].textContent, /600자/);
  assert.equal(el["copy-local-prompt"].disabled, true);
});

test("missing recommendation module disables local creation without affecting the image workflow", () => {
  const { el, fire } = setup({ recommendation: null });
  assert.equal(el["recommend-character"].disabled, true);
  assert.equal(el["build-local-prompt"].disabled, true);
  assert.equal(el["image-workflow"].hidden, false);
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-status"].textContent, /추천 모듈/);
  assert.equal(el["local-prompt-result"].hidden, true);
});

test("applying source context sends only valid bound profile photos to the image bridge", () => {
  const h = setup(), sourceUrl = importedContext().sources[0].url;
  const valid = { label: "루나 · 사진 1", url: "https://image.zeta-ai.io/profile-image/character/luna.webp", sourceUrl };
  const alternate = { ...valid, label: "루나 · 사진 2", url: "https://image.zeta-ai.io/profile-image/character/luna-2.webp" };
  const data = importedContext({ profileImage: alternate, profileImages: [valid, alternate,
    { ...valid, url: "https://unrelated.example/profile-image/photo.webp" },
    { ...valid, url: "https://image.zeta-ai.io/avatar/creator.webp" },
    { ...valid, sourceUrl: "https://zeta-ai.io/ko/plots/another/profile" }] });
  assert.equal(h.importContext(data), true);
  assert.equal(h.state.imageImports.length, 1);
  assert.equal(h.state.imageImports[0].images.length, 2);
  assert.equal(h.state.imageImports[0].selectedUrl, alternate.url);
  assert.equal(h.state.paidSubmissions, 0);
});

test("pending source imports never replace or fetch images until applied, and source removal clears them", () => {
  const h = setup(), sourceUrl = importedContext().sources[0].url;
  const profileImage = { label: "프로필 사진", url: "https://image.zeta-ai.io/profile-image/character/default.webp", sourceUrl };
  h.fire("prompt-concept", "input", "작성 중인 세계관");
  assert.equal(h.importContext(importedContext({ profileImage })), false);
  assert.equal(h.state.imageImports.length, 0);
  h.fire("apply-imported-context", "click");
  assert.equal(h.state.imageImports[0].images.length, 1);
  assert.equal(h.importContext(importedContext()), false);
  assert.equal(h.state.imageImports.length, 1);
  h.fire("apply-imported-context", "click");
  assert.equal(h.state.imageImports.length, 2);
  assert.equal(h.state.imageImports[1].images.length, 0);
});

test("the profile image bridge accepts canonical plot covers and rejects lookalike paths", () => {
  const h = setup(), sourceUrl = importedContext().sources[0].url;
  const cover = { label: "대표 이미지", sourceUrl, url: "https://image.zeta-ai.io/plot-cover-image/story/cover.webp" };
  h.importContext(importedContext({ profileImage: cover, profileImages: [cover,
    { ...cover, url: "https://image.zeta-ai.io/plot-cover-image/story/cover.svg" },
    { ...cover, url: "https://image.zeta-ai.io/profile-image/unbound.webp" },
    { ...cover, url: "https://image.zeta-ai.io/plot-cover-image/story/cover.webp/extra" },
    { ...cover, url: "https://image.zeta-ai.io.example/plot-cover-image/story/cover.webp" }] }));
  assert.equal(h.state.imageImports[0].images.length, 1);
  assert.equal(h.state.imageImports[0].selectedUrl, cover.url);
});

const designFieldNames = ["episode", "concept", "worldbook", "character", "target", "appearance", "scene", "constraints"];
function currentDesignFields(h) {
  const input = Object.fromEntries(designFieldNames.map(key => [key, h.el[`prompt-${key}`].value]));
  if (h.el["prompt-recommendedProfile"].value.trim()) input.recommendedProfile = h.el["prompt-recommendedProfile"].value;
  return input;
}
function recommendationResponse(request) {
  return { schemaVersion: 1, requestId: request.requestId,
    worldSummary: "마법이 없는 항구 도시. 증기 기관을 사용한다.", castSummary: "서윤은 시민을 보호하는 경비대장이다.",
    unknowns: ["설정집 링크 열람 여부는 별도 확인이 필요하다."],
    candidates: Array.from({ length: request.count }, (_, index) => ({ id: `candidate-${index + 1}`, title: `항구 기록관 ${index + 1}`,
      target: `이름: 하린 ${index + 1}\n역할·직업: 항구 기록관\n대화 상대와의 관계: 경비대의 협력자 제안`,
      appearance: "검은 단발과 남색 코트, 작은 기록 수첩", personality: "실패를 숨기지 않고 먼저 인정하는 성격",
      ability: "잉크와 필체를 비교한다. 가까이에서 관찰해야 하며 초능력은 없다.",
      scene: "항구 기록실의 상반신 초상", constraints: "현대 전자 기기와 마법 효과 제외",
      rationale: "기존 경비대장과 역할이 겹치지 않는 정보 협력자다.", sourceIds: request.sourceIds.filter(id => id === "concept"),
      uncertainties: ["경비대와의 관계는 창작 제안이다."] })) };
}
function appliedTarget(candidate) {
  return `${candidate.target}\n성격·말투: ${candidate.personality}\n능력·특기: ${candidate.ability}`;
}
function prepareDesign(h, data = importedContext(), count = 3) {
  h.importContext(data);
  h.fire("design-count", "change", String(count));
  h.fire("build-design-request", "click");
  const request = Design.buildRequest(currentDesignFields(h), { sources: data.sources, count });
  const response = recommendationResponse(request);
  return { request, response };
}
function parseDesign(h, response) {
  h.fire("design-response-input", "input", JSON.stringify(response));
  h.fire("parse-design-response", "click");
}
function commonDesign(count = 1) {
  return { schemaVersion: 1, candidates: Array.from({ length: count }, (_, index) => ({
    title: `공통 유형 ${index + 1}`, target: `이름: 수동 인물 ${index + 1}\n역할·직업: 항구 기록관`,
    appearance: "검은 머리와 남색 작업복", personality: "차분하고 신중하다.",
    ability: "기록을 대조한다. 원본이 필요하다.", rationale: "조용한 항구 소개에 어울리는 기록관이다."
  })) };
}
function chooseDesign(h, id = "candidate-1") {
  const button = h.el["design-candidates"].children.flatMap(card => card.children)
    .find(node => node.dataset.designCandidateId === id);
  assert.ok(button, "expected candidate selection button");
  button.dispatchEvent({ type: "click" });
  return button;
}

function workingDraftStore() {
  const data = {}, writes = [];
  const area = {
    async get(key) { return { [key]: data[key] && structuredClone(data[key]) }; },
    async set(value) { Object.assign(data, structuredClone(value)); writes.push(structuredClone(value)); }
  };
  return { data, writes, module: { createStore: () => DraftStore.createStore({ storage: area, now: () => 1800000000000 }) } };
}

test("common JSON with 1, 2 or 4 candidates imports, applies and reopens without a request or source", async () => {
  for (const count of [1, 2, 4]) {
    const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
    const response = commonDesign(count), raw = JSON.stringify(response);
    const candidateId = Design.parseImportedResponse(raw).candidates[0].id;
    h.fire("design-response-input", "input", raw);
    assert.equal(h.el["parse-design-response"].disabled, false);
    h.fire("parse-design-response", "click");
    assert.equal(h.el["design-candidates"].children.length, count);
    assert.equal(h.el["design-request-output"].value, "");
    assert.equal(h.el["design-import-status"].hidden, false);
    assert.equal(h.el["prompt-target"].value, "");
    chooseDesign(h, candidateId);
    h.fire("design-edit-appearance", "input", "사용자가 고친 붉은 코트");
    h.fire("apply-design-candidate", "click");
    assert.equal(h.el["prompt-target"].value, appliedTarget(response.candidates[0]));
    assert.equal(h.el["prompt-appearance"].value, "사용자가 고친 붉은 코트");
    assert.equal(h.state.paidSubmissions, 0);
    await settle(); await h.flushDraft();
    assert.ok(store.data[DraftStore.STORAGE_KEY], h.el["character-draft-status"].textContent);
    const snapshot = store.data[DraftStore.STORAGE_KEY].snapshot;
    assert.equal(snapshot.design.requestSeed, null);
    assert.equal(snapshot.design.responseMode, "import");
    assert.equal(snapshot.design.count, 3); // Request preferences are independent of imported count.
    assert.equal(snapshot.design.validatedText, raw);
    const reopened = setup({ draftStore: store.module }); await settle();
    assert.equal(reopened.el["design-candidates"].children.length, count);
    assert.equal(reopened.el["design-edit-appearance"].value, "사용자가 고친 붉은 코트");
    assert.equal(reopened.el["apply-design-candidate"].disabled, false);
    assert.equal(reopened.el["design-response-input"].value, raw);
    assert.equal(reopened.el["prompt-target"].value, h.el["prompt-target"].value);
    assert.equal(reopened.state.paidSubmissions, 0);
  }
});

test("invalid manual JSON preserves previous candidates and edits across save and reopen", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const response = commonDesign(), raw = JSON.stringify(response), id = Design.parseImportedResponse(raw).candidates[0].id;
  parseDesign(h, response); chooseDesign(h, id);
  h.fire("design-edit-appearance", "input", "저장할 수작업 외형");
  const before = currentDesignFields(h), card = h.el["design-candidates"].children[0];
  const invalid = raw.replace('"차분하고 신중하다."', '"대사는 "안녕"이다."');
  h.fire("design-response-input", "input", invalid); h.fire("parse-design-response", "click");
  assert.equal(h.el["design-candidates"].children[0], card);
  assert.equal(h.el["design-results"].hidden, false);
  assert.equal(h.el["design-edit-appearance"].value, "저장할 수작업 외형");
  assert.deepEqual(currentDesignFields(h), before);
  assert.match(h.el["design-status"].textContent, /줄|열/);
  assert.match(h.el["design-status"].textContent, /따옴표/);
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  await settle(); await h.flushDraft();
  assert.ok(store.data[DraftStore.STORAGE_KEY], h.el["character-draft-status"].textContent);
  const reopened = setup({ draftStore: store.module }); await settle();
  assert.equal(reopened.el["design-response-input"].value, invalid);
  assert.equal(reopened.el["design-edit-appearance"].value, "저장할 수작업 외형");
  assert.equal(reopened.el["design-candidates"].children.length, 1);
  // Returning to the last validated text restores the previous selection and edits.
  reopened.fire("design-response-input", "input", raw);
  assert.equal(reopened.el["apply-design-candidate"].disabled, false);
});

test("foreign request identity and candidate count import explicitly, with no fabricated source binding", () => {
  const h = setup(), { response } = prepareDesign(h);
  response.requestId = "external-session";
  response.candidates = response.candidates.slice(0, 2);
  response.candidates[0].sourceIds = ["foreign-introduction"];
  parseDesign(h, response); chooseDesign(h);
  assert.equal(h.el["design-candidates"].children.length, 2);
  assert.match(h.el["design-selected-preview"].textContent, /foreign-introduction/);
  assert.match(h.el["design-selected-preview"].textContent, /일치 여부를 검증하지 않았습니다/);
  h.fire("prompt-concept", "input", "달라진 메인 소개");
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  assert.equal(h.el["parse-design-response"].disabled, false);
  h.fire("parse-design-response", "click"); chooseDesign(h);
  assert.equal(h.el["apply-design-candidate"].disabled, false);
});

test("quote repair is explicit, refreshes cards and summaries, and preserves the raw result and applied draft on reopen", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const previous = commonDesign(), id = Design.parseImportedResponse(JSON.stringify(previous)).candidates[0].id;
  parseDesign(h, previous); chooseDesign(h, id); h.fire("apply-design-candidate", "click");
  h.fire("design-edit-appearance", "input", "이전 후보에 작성한 편집");
  const before = currentDesignFields(h), card = h.el["design-candidates"].children[0];
  const next = commonDesign(2);
  next.worldSummary = "현대 병원의 야간 응급실";
  next.castSummary = "응급실에서 일하는 간호사";
  next.candidates[0].title = "응급실 기록 담당자";
  next.candidates[0].rationale = '근거: episode의 "응급실 출입선 바로 바깥"이라는 구절. 보완: 기록 담당 역할.';
  const valid = JSON.stringify(next), invalid = valid.replaceAll('\\"', '"');
  h.fire("design-response-input", "input", invalid); h.fire("parse-design-response", "click");
  assert.equal(h.el["design-candidates"].children[0], card);
  assert.equal(h.el["design-edit-appearance"].value, "이전 후보에 작성한 편집");
  assert.equal(h.el["design-response-input"].value, invalid);
  assert.equal(h.el["design-response-status"].hidden, false);
  assert.equal(h.el["design-response-status"].classes.has("error"), true);
  assert.equal(h.el["design-quote-repair"].hidden, false);
  assert.match(h.el["design-quote-repair-note"].textContent, /따옴표 2곳.*추천 2개/);
  assert.deepEqual(currentDesignFields(h), before);
  h.fire("repair-design-response", "click");
  assert.equal(h.el["design-response-input"].value, valid);
  assert.equal(h.el["design-response-original-text"].value, invalid);
  assert.equal(h.el["design-response-original"].hidden, false);
  assert.equal(h.el["design-quote-repair"].hidden, true);
  assert.equal(h.el["design-candidates"].children.length, 2);
  assert.equal(h.el["design-candidates"].children[0].children[0].textContent, "응급실 기록 담당자");
  assert.equal(h.el["design-world-summary"].textContent, next.worldSummary);
  assert.equal(h.el["design-cast-summary"].textContent, next.castSummary);
  assert.equal(h.el["design-editor"].hidden, true);
  assert.match(h.el["design-response-status"].textContent, /추천 2개와 설정 요약을 갱신/);
  assert.equal(h.el["design-response-status"].classes.has("error"), false);
  assert.deepEqual(currentDesignFields(h), before);
  await settle(); await h.flushDraft();
  const reopened = setup({ draftStore: store.module }); await settle();
  assert.equal(reopened.el["design-response-original-text"].value, invalid);
  assert.equal(reopened.el["design-response-input"].value, valid);
  assert.equal(reopened.el["design-world-summary"].textContent, next.worldSummary);
  assert.deepEqual(currentDesignFields(reopened), before);
  assert.equal(h.state.paidSubmissions, 0);
});

test("paste offers opt-in syntax repair for summary, prose arrays and control characters before the first import", () => {
  const h = setup(), response = commonDesign();
  response.worldSummary = '닉네임 "별빛"으로 대화한다.';
  response.unknowns = ['링크 "두 번째" 열람 불가'];
  response.candidates[0].uncertainties = ['대사 "안녕\r\n친구"가 맞는지 확인'];
  response.candidates[0].rationale += "\n새 항목\t설명";
  const valid = JSON.stringify(response, null, 2);
  const raw = valid.replaceAll('\\"', '"').replace("\\r\\n", "\r\n").replace("\\n새", "\n새").replace("\\t", "\t");
  const result = Design.repairImportedResponseQuotes(raw);
  assert.equal(result.text, valid);
  assert.deepEqual([result.quoteCount, result.lineBreakCount, result.tabCount], [6, 2, 1]);
  h.fire("design-response-input", "input", raw);
  assert.equal(h.el["design-response-input"].value, raw);
  assert.equal(h.el["parse-design-response"].hidden, true);
  assert.equal(h.el["repair-design-response"].disabled, false);
  assert.match(h.el["design-quote-repair-note"].textContent, /줄바꿈 2곳.*탭 1곳/);
  assert.equal(h.el["design-candidates"].children.length, 0);
  h.fire("repair-design-response", "click");
  assert.equal(h.el["design-response-original-text"].value, raw);
  assert.equal(h.el["design-response-input"].value, valid);
  assert.equal(h.el["design-candidates"].children.length, 1);
  assert.equal(h.el["parse-design-response"].hidden, false);
  h.fire("design-response-input", "input", valid.replace("\\n새", "\n새"));
  h.fire("repair-design-response", "click");
  assert.equal(h.el["design-response-input"].value, valid);
});

test("all five books survive a large draft, detached JSON export, restoration and invalidation", async () => {
  const store = workingDraftStore(), data = importedContext(), h = setup({ draftStore: store.module, download: async () => 2 });
  await settle();
  data.lorebooks = Array.from({ length: 5 }, (_, i) => ({
    url: `https://zeta-ai.io/ko/lorebooks/ref-${i}`, title: `설정집 ${i}`, text: "가".repeat(49994) + `끝문장${i}`
  }));
  for (const { url, title: label } of data.lorebooks) data.sources.push({ label, url });
  h.importContext(data);
  assert.match(h.el["lorebook-status"].textContent, /5\/5/);
  assert.equal(h.el["lorebook-previews"].children.length, 5);
  h.fire("prompt-target", "input", "보관 중인 캐릭터");
  h.fire("build-design-request", "click");
  assert.equal(h.el["download-design-context"].disabled, false);
  assert.match(h.el["design-file-help"].textContent, /파일과 복사한 요청문/);
  assert.doesNotMatch(h.el["design-request-output"].value, /끝문장4/);
  h.fire("download-design-context", "click"); await settle(); await h.flushDraft();
  const payload = JSON.parse(await h.state.blobs[0].blob.text());
  assert.deepEqual(payload.references.filter(ref => ref.id.startsWith("lorebook-")).map(entry => entry.text), data.lorebooks.map(b => b.text));
  assert.equal(h.state.downloads.length, 1);
  assert.equal(h.state.revoked.length, 1);
  const reopened = setup({ draftStore: store.module }); await settle();
  assert.equal(reopened.el["prompt-target"].value, "보관 중인 캐릭터");
  assert.match(reopened.el["lorebook-status"].textContent, /5\/5/);
  assert.equal(reopened.el["download-design-context"].disabled, false);
  data.lorebooks[1].text = "교체한 설정";
  reopened.importContext(data); reopened.fire("apply-imported-context", "click");
  assert.equal(reopened.el["download-design-context"].disabled, true);
  assert.equal(reopened.el["prompt-target"].value, "보관 중인 캐릭터");
});

test("a separately opened linked book repairs only that missing reference on confirmation", () => {
  const h = setup(), data = importedContext();
  const source = { label: "설정집", url: "https://zeta-ai.io/ko/lorebooks/book-one" };
  data.sources.push(source);
  h.importContext(data);
  h.fire("prompt-target", "input", "기존 작성 내용");
  const single = { fields: { worldbook: source.url, concept: "", character: "" }, sources: [source],
    lorebooks: [{ url: source.url, title: "첫째", text: "해가 지고 나면 항구가 닫힌다." }] };
  h.importContext(single);
  assert.match(h.el["lorebook-status"].textContent, /0\/1/);
  h.fire("apply-imported-context", "click");
  assert.equal(h.el["prompt-episode"].value, data.fields.episode);
  assert.equal(h.el["prompt-target"].value, "기존 작성 내용");
  h.fire("build-design-request", "click");
  assert.match(h.el["design-request-output"].value, /해가 지고 나면 항구/);
  assert.match(h.el["lorebook-status"].textContent, /1\/1/);
});

test("edited or structurally invalid JSON cannot use a previous quote-repair preview", () => {
  const h = setup(), previous = commonDesign(); parseDesign(h, previous);
  const card = h.el["design-candidates"].children[0];
  const broken = JSON.stringify(previous).replace('"차분하고 신중하다."', '"그는 "안녕"이라고 말한다."');
  h.fire("design-response-input", "input", broken); h.fire("parse-design-response", "click");
  assert.equal(h.el["repair-design-response"].disabled, false);
  h.fire("design-response-input", "input", '{"schemaVersion":1,"candidates":[');
  assert.equal(h.el["design-quote-repair"].hidden, true);
  h.fire("repair-design-response", "click");
  h.fire("parse-design-response", "click");
  assert.equal(h.el["design-candidates"].children[0], card);
  assert.equal(h.el["design-quote-repair"].hidden, true);
  assert.equal(h.el["design-response-original-text"].value, "");
  assert.equal(h.el["design-response-status"].classes.has("error"), true);
});

test("omitted imported summaries preserve the main introduction and cast in image prompts", () => {
  const h = setup(), data = importedContext(); h.importContext(data);
  const response = commonDesign(), id = Design.parseImportedResponse(JSON.stringify(response)).candidates[0].id;
  parseDesign(h, response); chooseDesign(h, id); h.fire("apply-design-candidate", "click");
  h.fire("local-prompt-form", "submit");
  assert.ok(h.el["local-prompt-output"].value.includes(data.fields.concept));
  assert.ok(h.el["local-prompt-output"].value.includes(data.fields.character));
  assert.equal(h.el["prompt-concept"].value, data.fields.concept);
  assert.equal(h.el["prompt-concept-count"].textContent.includes("선택한 요약 사용"), false);
});

test("new recommendation requests require and reveal the episode without discarding imported results", async () => {
  const calls = [], h = setup({ workspace: true, designService: { createService: () => ({ recommend: input => { calls.push(input); } }) } });
  const response = commonDesign(), id = Design.parseImportedResponse(JSON.stringify(response)).candidates[0].id;
  parseDesign(h, response); chooseDesign(h, id);
  const card = h.el["design-candidates"].children[0];
  h.fire("build-design-request", "click");
  assert.match(h.el["design-status"].textContent, /에피소드 내용/);
  assert.equal(h.el["prompt-episode"].focused, true);
  assert.ok(h.state.workspaceOpens.includes("source"));
  assert.equal(h.el["design-candidates"].children[0], card);
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(calls.length, 0);
  assert.equal(h.el["design-candidates"].children[0], card);
});

test("working draft reopens AI results, applied character, per-candidate edits, image request and profile preview", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-target", "input", "이름: 보존할 하린\n역할·직업: 오래된 항구의 기록관");
  h.fire("apply-design-candidate", "click"); h.fire("local-prompt-form", "submit");
  const generated = h.el["local-prompt-output"].value;
  assert.ok(generated);
  h.fire("image-prompt", "input", "직접 편집한 이미지 요청문\n줄바꿈도 유지");
  h.el["profile-preview"].hidden = false;
  h.fire("profile-draft-name", "input", "별도 이름");
  h.fire("profile-draft-description", "input", "직접 수정한 프로필 설명\n보존");
  chooseDesign(h, "candidate-2"); h.fire("design-edit-appearance", "input", "아직 적용하지 않은 두 번째 후보의 외형");
  await settle(); await h.flushDraft(); h.pagehide(); await settle();
  const beforeWrites = store.writes.length, restored = setup({ draftStore: store.module, workspace: true }); await settle();
  assert.deepEqual(currentDesignFields(restored), currentDesignFields(h));
  assert.equal(restored.el["design-response-input"].value, JSON.stringify(response));
  assert.equal(restored.el["design-edit-appearance"].value, "아직 적용하지 않은 두 번째 후보의 외형");
  assert.equal(restored.el["apply-design-candidate"].disabled, false);
  assert.equal(restored.el["local-prompt-output"].value, generated);
  assert.equal(restored.el["copy-local-prompt"].disabled, false);
  assert.equal(restored.el["image-prompt"].value, "직접 편집한 이미지 요청문\n줄바꿈도 유지");
  assert.equal(restored.el["profile-draft-name"].value, "별도 이름");
  assert.equal(restored.el["profile-draft-description"].value, "직접 수정한 프로필 설명\n보존");
  assert.equal(restored.el["profile-preview"].hidden, false);
  assert.equal(restored.state.paidSubmissions, 0);
  assert.equal(restored.state.workspaceModes.at(-1), restored.el["workflow-mode"].value);
  assert.deepEqual(restored.state.workspaceOpens, [], "restoration must not force an unrelated task tab");
  assert.match(restored.el["character-draft-status"].textContent, /^복원됨 · /);
  assert.equal(store.writes.length, beforeWrites, "restore must not overwrite its own cache");
  chooseDesign(restored, "candidate-1");
  assert.match(restored.el["design-edit-target"].value, /보존할 하린/);
});

test("long generated prompt restores with its warning and remains copyable without changing characters", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  h.build("마법 없는 항구의 기록. ".repeat(1800));
  const output = h.el["local-prompt-output"].value;
  assert.ok(output.length > 15000);
  h.fire("apply-local-prompt", "click");
  await settle(); await h.flushDraft(); h.pagehide(); await settle();
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["local-prompt-output"].value, output);
  assert.equal(restored.el["image-prompt"].value, output);
  assert.equal(restored.el["local-prompt-count"].classes.has("error"), true);
  assert.equal(restored.el["copy-local-prompt"].disabled, false);
  restored.fire("copy-local-prompt", "click"); await settle();
  assert.deepEqual(restored.state.copied, [output]);
  assert.deepEqual(currentDesignFields(restored), currentDesignFields(h));
  assert.equal(restored.state.paidSubmissions, 0);
  restored.clearOutput("local-prompt-output");
  assert.equal(restored.el["local-prompt-count"].classes.has("error"), false);
});

test("working draft preserves incomplete AI JSON and invalid custom traits while stale output remains disabled", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("apply-design-candidate", "click"); h.fire("local-prompt-form", "submit");
  h.fire("trait-height-other", "click"); h.fire("trait-height-custom", "input", "아직 정하지 않은 키".repeat(10));
  h.fire("design-response-input", "input", '{"requestId": "작성중인 JSON');
  await settle(); await h.flushDraft();
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["design-response-input"].value, '{"requestId": "작성중인 JSON');
  assert.equal(restored.el["trait-height-other"].getAttribute("aria-pressed"), "true");
  assert.equal(restored.el["trait-height-custom"].value, "아직 정하지 않은 키".repeat(10));
  assert.equal(restored.el["copy-local-prompt"].disabled, true);
  assert.equal(restored.el["apply-design-candidate"].disabled, true);
  assert.equal(restored.state.paidSubmissions, 0);
});

test("incoming settings wait for working draft restoration and offer replacement without losing character data", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle(); h.build();
  await settle(); await h.flushDraft();
  const next = setup({ draftStore: store.module, hash: "#character-context=new-profile" });
  next.importContext(importedContext()); await settle();
  assert.equal(next.el["prompt-target"].value, h.el["prompt-target"].value);
  assert.equal(next.el["character-import-pending"].hidden, false);
  assert.equal(next.el["prompt-concept"].value, h.el["prompt-concept"].value);
  next.fire("apply-imported-context", "click"); await settle();
  assert.equal(next.el["prompt-target"].value, Core.CHARACTER_TEMPLATES.target);
  assert.equal(next.el["prompt-concept"].value, importedContext().fields.concept);
  next.fire("restore-previous-work", "click");
  assert.equal(next.el["prompt-target"].value, h.el["prompt-target"].value);
  assert.equal(next.el["prompt-concept"].value, h.el["prompt-concept"].value);
});

test("older generation tabs cannot overwrite a newer saved draft", async () => {
  const store = workingDraftStore(), a = setup({ draftStore: store.module }), b = setup({ draftStore: store.module }); await settle();
  a.fire("prompt-target", "input", "먼저 저장한 새 캐릭터"); await settle(); await a.flushDraft();
  b.fire("prompt-target", "input", "다른 탭의 오래된 초안"); await settle(); await b.flushDraft();
  assert.equal(b.el["prompt-target"].value, "다른 탭의 오래된 초안");
  assert.match(b.el["character-draft-status"].textContent, /다른 생성 창/);
  assert.equal(store.data[DraftStore.STORAGE_KEY].snapshot.fields.target, "먼저 저장한 새 캐릭터");
});

test("typing while a cached draft loads preserves both the new input and the previous stored draft", async () => {
  const store = workingDraftStore(), first = setup({ draftStore: store.module }); await settle(); first.build(); await settle(); await first.flushDraft();
  const saved = structuredClone(store.data[DraftStore.STORAGE_KEY]); let release;
  const delayed = { createStore: () => ({ load: () => new Promise(resolve => { release = resolve; }), save: () => { throw new Error("Must not overwrite the previous draft"); } }) };
  const next = setup({ draftStore: delayed }); next.fire("prompt-target", "input", "복원보다 먼저 입력한 내용");
  release(saved); await settle();
  assert.equal(next.el["prompt-target"].value, "복원보다 먼저 입력한 내용");
  assert.match(next.el["character-draft-status"].textContent, /자동 복원을 보류/);
  assert.deepEqual(store.data[DraftStore.STORAGE_KEY], saved);
});

test("button-only work while draft loading also prevents late restoration and pagehide flushes pending edits", async () => {
  const store = workingDraftStore(), first = setup({ draftStore: store.module }); await settle();
  first.fire("prompt-target", "input", "닫기 직전 입력"); first.pagehide(); await settle();
  const saved = structuredClone(store.data[DraftStore.STORAGE_KEY]);
  assert.equal(saved.snapshot.fields.target, "닫기 직전 입력");
  let release;
  const delayed = { createStore: () => ({ load: () => new Promise(resolve => { release = resolve; }), save: () => { throw new Error("Must preserve stored draft"); } }) };
  const next = setup({ draftStore: delayed });
  // A restored browser form or local preview may exist before an input/change event.
  next.el["prompt-concept"].value = "직접 입력해 둔 세계관";
  next.el["prompt-target"].value = "새 기록관";
  next.fire("recommend-character", "click");
  const localRecommendation = next.el["recommendation-appearance"].value;
  release(saved); await settle();
  assert.equal(next.el["prompt-target"].value, "새 기록관");
  assert.equal(next.el["recommendation-appearance"].value, localRecommendation);
  assert.match(next.el["character-draft-status"].textContent, /자동 복원을 보류/);
});

test("applied summary budget matches generation, updates for edited traits, and never changes original references", () => {
  const h = setup(), data = importedContext({ fields: { concept: "긴소개".repeat(2400), worldbook: "설정집 링크 참고", character: "등장인물".repeat(1700) } });
  const { response } = prepareDesign(h, data);
  parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
  const expectedInput = { ...currentDesignFields(h),
    concept: `선택한 추천 결과의 세계관 요약 · 원문 검증 결과가 아님:\n${response.worldSummary}`,
    character: `선택한 추천 결과의 기존 등장인물 요약 · 새 이미지의 주인공이 아님:\n${response.castSummary}`, worldbook: "" };
  const recommendation = Object.fromEntries(["appearance", "personality", "ability"].map(key => [key, h.el[`recommendation-${key}`].value]));
  const budget = Core.analyzeCharacterPrompt(expectedInput, { recommendation, sources: data.sources });
  assert.match(h.el["prompt-budget-total"].textContent, new RegExp(`^총 ${budget.totalChars.toLocaleString("ko-KR")} /`));
  assert.match(h.el["prompt-budget-note"].textContent, /같은 외형은 한 번/);
  for (const key of ["concept", "worldbook", "character"]) assert.equal(h.el[`prompt-${key}`].value, data.fields[key]);
  h.fire("recommendation-ability", "input", recommendation.ability + " 추가 제한: 야간에만 가능.");
  const shown = h.el["prompt-budget-total"].textContent;
  assert.notEqual(shown, `총 ${budget.totalChars.toLocaleString("ko-KR")} / 15,000자 · ${budget.remainingChars.toLocaleString("ko-KR")}자 남음`);
  h.fire("local-prompt-form", "submit");
  assert.match(shown, new RegExp(`^총 ${h.el["local-prompt-output"].value.length.toLocaleString("ko-KR")} /`));
  assert.ok(h.el["local-prompt-output"].value.includes("추가 제한: 야간에만 가능."));
  h.fire("prompt-concept", "input", data.fields.concept + "새 설정");
  assert.equal(h.el["prompt-budget-total"].textContent, "총 글자 수 계산 대기");
  assert.match(h.el["prompt-budget-note"].textContent, /참고 설정이 바뀌어/);
});

test("export preserves the applied candidate, raw references and public image URLs without following an unapplied selection", async () => {
  const h = setup({ download: async () => 55 }), original = importedContext();
  const data = importedContext({ fields: { ...original.fields, worldbook: "긴 설정집 내용\n".repeat(1500) },
    sources: [...original.sources, { label: "설정집", url: "https://zeta-ai.io/ko/lorebooks/export-book" }],
    profileImages: [{ url: "https://image.zeta-ai.io/profile-image/public-test/photo-one.webp", sourceUrl: original.sources[0].url, label: "기본 사진" }] });
  const { request, response } = prepareDesign(h, data);
  parseDesign(h, response); chooseDesign(h, "candidate-1"); h.fire("apply-design-candidate", "click");
  h.fire("local-prompt-form", "submit");
  chooseDesign(h, "candidate-2"); // Selecting a preview must not rewrite an applied candidate's export metadata.
  h.fire("export-character-json", "click"); await settle();
  assert.equal(h.state.downloads.length, 1);
  const document = JSON.parse(await h.state.blobs[0].blob.text());
  assert.equal(document.selectedDesign.id, "candidate-1");
  assert.equal(document.selectedDesign.title, response.candidates[0].title);
  assert.equal(document.selectedDesign.requestId, request.requestId);
  assert.equal(document.selectedDesign.rationale, response.candidates[0].rationale);
  assert.equal(document.fields.worldbook, data.fields.worldbook);
  assert.equal(document.fields.target, appliedTarget(response.candidates[0]));
  assert.deepEqual(document.profileImages, data.profileImages);
  assert.equal(document.imagePrompt.includes(data.fields.worldbook), false);
  assert.ok(document.imagePrompt.includes(response.worldSummary));
  assert.equal(h.state.paidSubmissions, 0);
});

test("type recommendation request is local, permits blank target templates and retains every lorebook link", async () => {
  const h = setup(), data = importedContext({ fields: { concept: "항구 도시", worldbook: "PRIVATE-LOREBOOK-BODY".repeat(1000), character: "기존 경비대장" },
    sources: [...importedContext().sources, ...Array.from({ length: 5 }, (_, index) => ({ label: "설정집", url: `https://zeta-ai.io/ko/lorebooks/design-${index}` }))] });
  const { request } = prepareDesign(h, data, 5);
  assert.equal(h.el["design-request-output"].value, request.text);
  assert.equal(h.el["design-request-result"].hidden, false);
  assert.equal(h.el["design-request-output"].value.includes("PRIVATE-LOREBOOK-BODY"), false);
  assert.equal(h.el["prompt-worldbook"].value, data.fields.worldbook);
  for (const source of data.sources) assert.ok(request.text.includes(source.url));
  assert.deepEqual(h.state.copied, []);
  h.fire("copy-design-request", "click"); await settle();
  assert.deepEqual(h.state.copied, [request.text]);
  assert.equal(h.state.paidSubmissions, 0);
  assert.equal(h.el["prompt-target"].value, Core.CHARACTER_TEMPLATES.target);
});

test("review and selection preserve drafts until explicit apply; exact AI recommendation reaches image prompt with compact summaries", () => {
  const h = setup(), data = importedContext({ fields: { concept: "긴 소개 ".repeat(900), worldbook: "원본 설정집 ".repeat(1500), character: "긴 등장인물 설정 ".repeat(850) },
    sources: [...importedContext().sources, { label: "설정집", url: "https://zeta-ai.io/ko/lorebooks/long-book" }] });
  h.fire("prompt-target", "input", "보존 중인 나의 캐릭터");
  const { response } = prepareDesign(h, data);
  const before = currentDesignFields(h), imageImportCount = h.state.imageImports.length;
  parseDesign(h, response);
  assert.equal(h.el["design-results"].hidden, false);
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  assert.deepEqual(currentDesignFields(h), before);
  const choose = chooseDesign(h);
  assert.equal(choose.getAttribute("aria-pressed"), "true");
  assert.match(h.el["design-selected-preview"].textContent, /원문|자동 검증 결과가 아닙니다/);
  assert.deepEqual(currentDesignFields(h), before);
  assert.match(h.el["apply-design-candidate"].textContent, /내 캐릭터를 추천으로 교체/);
  const changed = [];
  for (const key of ["target", "appearance", "scene", "constraints"]) h.el[`prompt-${key}`].addEventListener("input", () => changed.push(key));
  h.fire("apply-design-candidate", "click");
  assert.deepEqual(changed, ["target", "appearance", "scene", "constraints"]);
  for (const key of ["concept", "worldbook", "character"]) assert.equal(h.el[`prompt-${key}`].value, before[key]);
  for (const key of ["concept", "character"]) {
    assert.match(h.el[`prompt-${key}-count`].textContent, /원문 보존 · 최종 요청문에는 선택한 요약 사용/);
    assert.equal(h.el[`prompt-${key}-count`].textContent.includes("한도 초과"), false);
  }
  assert.match(h.el["prompt-worldbook-count"].textContent, /설정집 1개 링크만/);
  assert.equal(h.state.imageImports.length, imageImportCount);
  h.fire("local-prompt-form", "submit");
  const output = h.el["local-prompt-output"].value, selected = response.candidates[0];
  assert.ok(output.length > 0 && output.length <= 6000, h.el["local-prompt-status"].textContent);
  for (const key of ["appearance", "personality", "ability"]) {
    assert.equal(h.el[`recommendation-${key}`].value, selected[key]);
    assert.ok(output.includes(selected[key]));
  }
  assert.ok(output.includes(response.worldSummary)); assert.ok(output.includes(response.castSummary));
  assert.equal(output.includes(data.fields.character), false);
  assert.equal(output.includes(data.fields.worldbook), false);
  assert.ok(output.includes(data.sources[1].url));
  assert.equal(h.state.paidSubmissions, 0); assert.deepEqual(h.state.copied, []);
  h.fire("apply-local-prompt", "click");
  assert.equal(h.el["image-prompt"].value, output);
  assert.equal(h.state.paidSubmissions, 0);
});

test("changed request inputs and edited response text cannot apply stale type recommendations", async () => {
  for (const change of [
    h => h.fire("prompt-target", "input", "새로 원하는 주인공"),
    h => h.fire("prompt-worldbook", "input", "바뀐 세계관"),
    h => h.fire("design-count", "change", "5"),
    h => h.fire("design-response-input", "input", "수정 중인 결과")
  ]) {
    const h = setup(), { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
    change(h); const before = currentDesignFields(h), pasted = h.el["design-response-input"].value;
    assert.equal(h.el["apply-design-candidate"].disabled, true);
    h.fire("apply-design-candidate", "click");
    assert.deepEqual(currentDesignFields(h), before);
    assert.equal(h.el["design-response-input"].value, pasted);
    if (pasted !== "수정 중인 결과") {
      assert.equal(h.el["copy-design-request"].disabled, true);
      h.fire("copy-design-request", "click"); await settle(); assert.deepEqual(h.state.copied, []);
      // An explicit manual import now accepts the common format against the
      // changed inputs; stale candidates remain blocked until this action.
      assert.equal(h.el["parse-design-response"].disabled, false);
      h.fire("parse-design-response", "click"); assert.equal(h.el["design-results"].hidden, false);
      chooseDesign(h);
      assert.equal(h.el["apply-design-candidate"].disabled, false);
      assert.match(h.el["design-selected-preview"].textContent, /일치 여부를 검증하지 않았습니다/);
    }
  }
});

test("invalid or wrong-request JSON never changes the character draft or enables apply", () => {
  for (const invalid of ["이 결과는 JSON이 아닙니다.", "{", JSON.stringify({ requestId: "wrong" })]) {
    const h = setup(); prepareDesign(h); const before = currentDesignFields(h);
    h.fire("design-response-input", "input", invalid); h.fire("parse-design-response", "click");
    assert.equal(h.el["design-results"].hidden, true);
    assert.equal(h.el["apply-design-candidate"].disabled, true);
    assert.deepEqual(currentDesignFields(h), before);
    assert.equal(h.el["design-response-input"].value, invalid);
    assert.ok(h.el["design-status"].classes.has("error"));
  }
});

test("one reviewed response can switch applied candidates without another AI request while manual edits block reuse", () => {
  const h = setup(), { request, response } = prepareDesign(h);
  response.candidates[1].personality = "판단 근거를 설명하고 신중히 협상하는 성격";
  response.candidates[1].ability = "서로 다른 문서의 거래 조건을 비교한다. 기록이 없으면 판단을 보류한다.";
  parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
  h.fire("local-prompt-form", "submit"); h.fire("apply-local-prompt", "click");
  const firstImagePrompt = h.el["image-prompt"].value;
  assert.ok(firstImagePrompt.includes(response.candidates[0].target));
  h.fire("workflow-mode", "change", "prompt");
  const second = chooseDesign(h, "candidate-2");
  assert.equal(second.getAttribute("aria-pressed"), "true");
  assert.equal(h.el["apply-design-candidate"].disabled, false);
  assert.equal(h.el["copy-design-request"].disabled, false, "the original desired conditions have not changed");
  assert.doesNotMatch(h.el["design-request-output"].value, /하린 1|priorSuggestions/);
  assert.equal(h.el["parse-design-response"].disabled, false);
  h.fire("apply-design-candidate", "click");
  assert.equal(h.el["prompt-target"].value, appliedTarget(response.candidates[1]));
  assert.equal(h.el["copy-local-prompt"].disabled, true);
  assert.equal(h.el["apply-local-prompt"].disabled, true);
  assert.equal(h.el["image-prompt"].value, firstImagePrompt);
  h.fire("local-prompt-form", "submit");
  assert.ok(h.el["local-prompt-output"].value.includes(response.candidates[1].personality));
  assert.ok(h.el["local-prompt-output"].value.includes(response.candidates[1].ability));
  assert.equal(h.el["local-prompt-output"].value.includes(response.candidates[0].target), false);
  assert.equal(h.el["design-request-output"].value, request.text);
  assert.equal(h.el["design-response-input"].value, JSON.stringify(response));
  assert.equal(h.state.paidSubmissions, 0); assert.deepEqual(h.state.copied, []);
  h.fire("prompt-target", "input", "선택 이후 사용자가 직접 편집한 인물");
  chooseDesign(h, "candidate-1"); h.fire("apply-design-candidate", "click");
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  assert.equal(h.el["prompt-target"].value, "선택 이후 사용자가 직접 편집한 인물");
  assert.ok(h.el["design-status"].classes.has("error"));
});

test("applied type recommendations survive target edits only by explicit keep and never reuse a changed source summary", () => {
  const h = setup(), { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
  h.fire("local-prompt-form", "submit"); const output = h.el["local-prompt-output"].value;
  h.fire("prompt-target", "input", "사용자가 직접 고친 캐릭터"); h.fire("local-prompt-form", "submit");
  assert.equal(h.el["local-prompt-output"].value, output);
  assert.equal(h.el["apply-local-prompt"].disabled, true);
  h.fire("keep-recommendation", "click"); h.fire("local-prompt-form", "submit");
  assert.ok(h.el["local-prompt-output"].value.includes(response.candidates[0].ability));
  assert.ok(h.el["local-prompt-output"].value.includes("사용자가 직접 고친 캐릭터"));
  h.fire("prompt-concept", "input", "완전히 바뀐 세계관");
  assert.equal(h.el["keep-recommendation"].disabled, true);
  h.fire("keep-recommendation", "click"); h.fire("local-prompt-form", "submit");
  assert.match(h.el["local-prompt-status"].textContent, /이전 추천의 세계관 요약/);
  assert.equal(h.el["copy-local-prompt"].disabled, true);
  h.fire("refresh-recommendation", "click"); h.fire("local-prompt-form", "submit");
  assert.ok(h.el["local-prompt-output"].value.includes("완전히 바뀐 세계관"));
  assert.equal(h.el["local-prompt-output"].value.includes(response.worldSummary), false);
});

test("candidate apply waits for active image requests and pending imports leave the current request intact", () => {
  const h = setup(), { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  const before = currentDesignFields(h);
  h.el["generation-form"].attributes["aria-busy"] = "true"; h.el["cancel-request"].disabled = false;
  h.fire("apply-design-candidate", "click"); assert.deepEqual(currentDesignFields(h), before);
  assert.match(h.el["design-status"].textContent, /진행 중/);
  h.el["generation-form"].attributes["aria-busy"] = "false";
  h.importContext(importedContext({ fields: { concept: "아직 적용하지 않은 새 세계관", worldbook: "", character: "" } }));
  assert.equal(h.el["copy-design-request"].disabled, false);
  assert.equal(h.el["apply-design-candidate"].disabled, false);
  h.fire("apply-imported-context", "click");
  assert.equal(h.el["copy-design-request"].disabled, true);
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  assert.equal(h.el["design-response-input"].value, JSON.stringify(response));
});

test("recommended profiles remain separate from cast and all reach copy prompts and restored drafts", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const profiles = "[추천 대화 프로필 1]\n이름: 기록관\n설명: 항구의 기록을 조사한다.\n\n[추천 대화 프로필 2]\n이름: 경비원\n설명: 항구를 순찰한다.";
  const data = importedContext({ fields: { recommendedProfile: profiles } });
  const { request, response } = prepareDesign(h, data);
  assert.equal(h.el["prompt-recommendedProfile"].value, profiles);
  assert.equal(h.el["prompt-character"].value, data.fields.character);
  assert.ok(request.text.includes(profiles.replaceAll("\n", "\\n")) || request.text.includes(profiles));
  h.fire("copy-design-request", "click"); await settle();
  assert.ok(h.state.copied[0].includes("기록관")); assert.ok(h.state.copied[0].includes("경비원"));
  parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "사용자가 선택한 붉은 코트");
  h.fire("apply-design-candidate", "click");
  const target = h.el["prompt-target"].value, raw = h.el["design-response-input"].value;
  h.fire("local-prompt-form", "submit");
  assert.ok(h.el["local-prompt-output"].value.includes(profiles), h.el["local-prompt-status"].textContent);
  assert.equal(h.el["prompt-recommendedProfile"].value, profiles);
  await h.flushDraft();
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["prompt-recommendedProfile"].value, profiles);
  assert.equal(restored.el["prompt-target"].value, target);
  assert.equal(restored.el["design-response-input"].value, raw);
  assert.equal(restored.el["design-edit-appearance"].value, "사용자가 선택한 붉은 코트");
  assert.equal(restored.el["copy-local-prompt"].disabled, false);
  assert.equal(restored.state.paidSubmissions, 0);
});

const martialProfiles = ["공명자", "흑사마녀", "천향신검"].map((name, i) =>
  `[추천 대화 프로필 ${i + 1}]\n이름: 여우니름\n설명:\n◦별호: ${name}\n◦경지: 현경\n■ 사용 무공\n${["무극멸신공", "마사제어공", "만화귀원검결"][i]} — 설명`).join("\n\n");

test("all five incomplete replies are flagged, repair is non-destructive and fixed names reach the applied character", async () => {
  const h = setup(), data = importedContext({ fields: { recommendedProfile: martialProfiles } });
  const { response } = prepareDesign(h, data, 5);
  assert.equal(h.el["design-profile-controls"].hidden, false);
  assert.match(h.el["design-profile-summary"].textContent, /프로필 3개 · 공통 항목 별호 · 경지 · 사용 무공/);
  parseDesign(h, response);
  const warning = h.el["design-profile-review"].textContent;
  assert.equal(warning.match(/별호 누락/g).length, 5);
  assert.equal(warning.match(/고유 무공명 누락/g).length, 5);
  const previous = currentDesignFields(h);
  chooseDesign(h);
  h.fire("design-edit-appearance", "input", "직접 편집한 짙은 머리");
  h.fire("design-profile-repair", "click"); await settle();
  assert.equal(h.state.copied.length, 1);
  assert.ok(h.state.copied[0].includes("직접 편집한 짙은 머리"));
  assert.equal(h.state.copied[0].match(/고유 무공명 누락/g).length, 5);
  assert.deepEqual(currentDesignFields(h), previous);
  assert.equal(h.el["design-response-input"].value, JSON.stringify(response));
  assert.equal(h.state.paidSubmissions, 0);
  response.candidates.forEach((candidate, i) => {
    candidate.target += "\n경지: 화경\n별호: " + ["묵로객", "벽운자", "청운객", "백로선", "오월객"][i];
    candidate.ability = ["운무귀적결", "벽운심법", "청운보", "백로귀결", "오월귀심공"][i] + " — 원리와 한계";
  });
  parseDesign(h, response);
  assert.equal(h.el["design-profile-repair"].hidden, true);
  assert.match(h.el["design-profile-review"].textContent, /후보 5개/);
  for (const candidate of response.candidates) {
    chooseDesign(h, candidate.id); h.fire("apply-design-candidate", "click");
    assert.ok(h.el["prompt-target"].value.includes(candidate.ability));
    assert.ok(h.el["prompt-target"].value.includes(candidate.target.split("별호: ")[1]));
  }
});

test("profile modes invalidate the request, restore from drafts and preserve manual targets on imported JSON", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module, clipboardFailure: true }); await settle();
  prepareDesign(h, importedContext({ fields: { recommendedProfile: martialProfiles } }));
  parseDesign(h, commonDesign());
  h.fire("design-profile-repair", "click"); await settle();
  assert.equal(h.el["design-profile-repair-text"].hidden, false);
  assert.ok(h.el["design-profile-repair-text"].selected);
  h.fire("design-profile-mode", "change", "off");
  assert.equal(h.el["copy-design-request"].disabled, true);
  assert.equal(h.el["design-profile-repair-text"].value, "");
  h.fire("build-design-request", "click");
  assert.doesNotMatch(h.el["design-request-output"].value, /여우니름|공명자|고유 무공명/);
  h.fire("design-profile-mode", "change", "creative");
  h.fire("design-mode-target-manual", "click");
  const fixed = "이름: 내 인물\n별호: 없음\n무공: 없음  ";
  h.fire("design-manual-target", "input", fixed);
  h.fire("build-design-request", "click");
  assert.match(h.el["design-request-output"].value, /적극적인 창작/);
  parseDesign(h, commonDesign()); chooseDesign(h);
  assert.equal(h.el["design-profile-repair"].hidden, true);
  h.fire("apply-design-candidate", "click");
  assert.equal(h.el["prompt-target"].value, fixed);
  await h.flushDraft();
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["design-profile-mode"].value, "creative");
  assert.equal(restored.el["prompt-target"].value, fixed);
  assert.equal(restored.el["design-request-output"].value, h.el["design-request-output"].value);
});

test("new profile imports wait for review and removing the optional reference leaves AI and character text intact", () => {
  const h = setup(), { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("apply-design-candidate", "click");
  const target = h.el["prompt-target"].value, raw = h.el["design-response-input"].value;
  const profiles = "[추천 대화 프로필 1]\n이름: 학생\n설명: 학교에 입학한다.\n\n[추천 대화 프로필 2]\n이름: 교수\n설명: 학교에서 가르친다.";
  assert.equal(h.importContext(importedContext({ fields: { recommendedProfile: profiles } })), false);
  assert.equal(h.el["prompt-recommendedProfile"].value, "");
  assert.equal(h.el["character-import-pending"].hidden, false);
  assert.equal(h.el["prompt-target"].value, target); assert.equal(h.el["design-response-input"].value, raw);
  h.fire("apply-imported-context", "click");
  assert.equal(h.el["prompt-recommendedProfile"].value, profiles);
  assert.equal(h.el["prompt-target"].value, target); assert.equal(h.el["design-response-input"].value, raw);
  h.fire("prompt-recommendedProfile", "input", "");
  assert.equal(h.el["prompt-target"].value, target); assert.equal(h.el["design-response-input"].value, raw);
  h.fire("build-design-request", "click");
  assert.ok(!h.el["design-request-output"].value.includes("recommended-player-profiles"));
});

test("pre-profile drafts restore active AI edits and generated prompts without rebinding or clearing them", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "이전 버전에서 고친 외형");
  h.fire("apply-design-candidate", "click"); h.fire("local-prompt-form", "submit");
  await h.flushDraft();
  const snapshot = store.data[DraftStore.STORAGE_KEY].snapshot;
  delete snapshot.fields.recommendedProfile; delete snapshot.design.requestSeed.fields.recommendedProfile;
  const original = structuredClone(snapshot);
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["prompt-recommendedProfile"].value, "");
  assert.equal(restored.el["design-response-input"].value, original.design.responseText);
  assert.equal(restored.el["design-edit-appearance"].value, "이전 버전에서 고친 외형");
  assert.equal(restored.el["prompt-target"].value, original.fields.target);
  assert.equal(restored.el["local-prompt-output"].value, original.generated.text);
  assert.equal(restored.el["copy-local-prompt"].disabled, false);
  assert.equal(restored.el["apply-design-candidate"].disabled, false);
});

test("type request clipboard fallback preserves the request and missing design module leaves existing workflow usable", async () => {
  const h = setup({ clipboardFailure: true }); prepareDesign(h);
  h.fire("copy-design-request", "click"); await settle();
  assert.equal(h.el["design-request-output"].selected, true);
  assert.match(h.el["design-status"].textContent, /Ctrl\+C/);
  const missing = setup({ design: null });
  assert.equal(missing.el["build-design-request"].disabled, true);
  missing.build(); assert.ok(missing.el["local-prompt-output"].value);
});

function fakeDesignService(recommend, revise = revisionApiResult) {
  const calls = [], revisionCalls = [];
  return { calls, revisionCalls, createService: () => ({ recommend(value) { calls.push(value); return recommend(value); },
    revise(value) { revisionCalls.push(value); return revise(value); } }),
    safeError: error => ({ code: error?.code || "NETWORK", message: error?.code === "KEY_REQUIRED"
      ? "Google API 키를 먼저 등록해 주세요." : "추천 요청을 처리하지 못했습니다." }) };
}
function revisionApiResult(value) {
  const request = Design.buildRevisionRequest(value.fields, { sources: value.sources, count: value.count, creativity: value.creativity,
    fieldModes: value.fieldModes, profileMode: value.profileMode, priorSuggestions: value.priorSuggestions }, value.response, value.id, value.edits);
  const candidate = Design.candidateForEditing(value.response, value.id, value.edits);
  const response = { ...value.response, requestId: request.requestId, candidates: [{ ...candidate,
    target: `이름: ${request.revision.name}\n역할·직업: 수정한 능력을 연구하는 실습생\n성격·말투: ${candidate.personality}\n대화 상대와의 관계: 실습을 도와주는 선배와 협력한다.\n능력·특기: ${candidate.ability}\n목표·배경: 새 능력을 안전하게 사용할 수 있도록 훈련한다.`,
    scene: request.revision.locked.scene ?? "안전한 훈련장에서 연습하는 모습",
    rationale: "수정한 성격·능력에 맞춰 역할과 배경을 정리했다."
  }] };
  for (const result of response.candidates) Object.assign(result, request.manualFields || {});
  return { requestId: request.requestId, text: JSON.stringify(response), response };
}
function apiResult(value) {
  const request = Design.buildRequest(value.fields, { sources: value.sources, count: value.count, creativity: value.creativity,
    fieldModes: value.fieldModes, profileMode: value.profileMode, priorSuggestions: value.priorSuggestions });
  const response = recommendationResponse(request);
  for (const candidate of response.candidates) Object.assign(candidate, request.manualFields || {});
  return { requestId: request.requestId, text: JSON.stringify(response), response };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test("Gemini recommendation loads 3 or 5 candidates for explicit review and apply without auto-generating images", async () => {
  for (const count of [3, 5]) {
    const service = fakeDesignService(async value => apiResult(value)), h = setup({ designService: service });
    h.importContext(importedContext()); h.fire("prompt-target", "input", "기존에 작성한 새 인물");
    h.fire("design-count", "change", String(count));
    const before = currentDesignFields(h);
    h.fire("recommend-design-api", "click");
    assert.equal(h.el["design-request-result"].hidden, false);
    assert.equal(h.el["copy-design-request"].disabled, false);
    assert.equal(h.el["recommend-design-api"].disabled, true);
    h.fire("recommend-design-api", "click");
    await settle();
    assert.equal(service.calls.length, 1);
    assert.equal(service.calls[0].count, count);
    assert.equal(h.el["recommend-design-api"].disabled, false);
    assert.equal(h.el["cancel-design-api"].disabled, true);
    assert.equal(h.el["design-results"].hidden, false);
    assert.equal(h.el["design-candidates"].children.length, count);
    assert.deepEqual(currentDesignFields(h), before);
    assert.equal(h.el["apply-design-candidate"].disabled, true);
    chooseDesign(h); h.fire("apply-design-candidate", "click");
    const response = JSON.parse(h.el["design-response-input"].value);
    assert.equal(h.el["prompt-target"].value, appliedTarget(response.candidates[0]));
    h.fire("local-prompt-form", "submit");
    assert.ok(h.el["local-prompt-output"].value.includes(response.candidates[0].personality));
    assert.equal(h.state.paidSubmissions, 0);
    assert.deepEqual(h.state.copied, []);
  }
});

function fakeContextStore(initial = null) {
  const state = { saved: initial, writes: [], clears: 0, loads: 0 };
  return { state, createStore: () => ({
    async load() { state.loads++; return state.saved; },
    async save(context) { state.writes.push(context); state.saved = { savedAt: 1796700000000, context }; return state.saved; },
    async clear() { state.saved = null; state.clears++; }
  }) };
}

test("an applied import is cached without an API key and reopens as references with no character draft", async () => {
  const store = fakeContextStore(), first = setup({ contextStore: store });
  await settle();
  assert.match(first.el["design-context-status"].textContent, /빈 화면/);
  const sourceUrl = importedContext().sources[0].url;
  const photo = { label: "보관한 사진", url: "https://image.zeta-ai.io/profile-image/character/luna.webp", sourceUrl };
  first.importContext(importedContext({ profileImages: [photo], profileImage: photo }));
  first.fire("prompt-target", "input", "나만의 새 캐릭터 초안");
  await settle();
  assert.equal(store.state.writes.length, 1);
  assert.deepEqual(Object.keys(store.state.saved.context.fields), ["episode", "concept", "worldbook", "character", "recommendedProfile"]);
  assert.equal(JSON.stringify(store.state.saved).includes("나만의 새 캐릭터"), false);
  first.pagehide();
  const reopened = setup({ contextStore: store }); await settle();
  assert.equal(reopened.el["prompt-concept"].value, importedContext().fields.concept);
  assert.equal(reopened.el["prompt-target"].value, "");
  assert.equal(reopened.el["design-response-input"].value, "");
  assert.equal(reopened.state.imageImports.length, 1);
  assert.equal(reopened.state.imageImports[0].options.load, false);
  assert.equal(reopened.state.imageImports[0].images[0].url, photo.url);
  assert.equal(reopened.state.imageImports[0].selectedUrl, photo.url);
  assert.deepEqual(Object.keys(store.state.saved.context.profileImages[0]), ["url", "sourceUrl", "label"]);
  assert.equal(reopened.state.paidSubmissions, 0);
  assert.equal(store.state.writes.length, 1);
});

test("a pending replacement is not cached until the user applies it", async () => {
  const store = fakeContextStore(), h = setup({ contextStore: store }); await settle();
  h.importContext(importedContext()); await settle();
  const replacement = importedContext({ fields: { concept: "두 번째 프로필", character: "두 번째 인물", worldbook: "" } });
  h.importContext(replacement); await settle();
  assert.equal(store.state.writes.length, 1);
  assert.equal(store.state.saved.context.fields.concept, importedContext().fields.concept);
  h.fire("keep-current-context", "click"); await settle();
  assert.equal(store.state.writes.length, 1);
  h.importContext(replacement); h.fire("apply-imported-context", "click"); await settle();
  assert.equal(store.state.writes.length, 2);
  assert.equal(store.state.saved.context.fields.concept, "두 번째 프로필");
});

test("cache persistence failure preserves imported content and leaves manual prompt generation usable", async () => {
  const store = { createStore: () => ({ async load() { return null; }, async save() { throw new Error("private storage details"); } }) };
  const h = setup({ contextStore: store }); await settle();
  h.importContext(importedContext()); await settle();
  assert.match(h.el["design-context-status"].textContent, /현재 설정은 사용할 수/);
  assert.equal(h.el["design-context-status"].textContent.includes("private"), false);
  h.fire("build-design-request", "click"); h.fire("copy-design-request", "click"); await settle();
  assert.match(h.state.copied[0], /불러온 도시/);
  assert.equal(h.el["prompt-concept"].value, importedContext().fields.concept);
});

test("six button groups and other inputs merge into copied recommendations without overwriting manual fields", async () => {
  const h = setup(); h.importContext(importedContext());
  h.fire("prompt-target", "input", "  손으로 적은 인물\n역할: 관측사  ");
  h.fire("prompt-appearance", "input", "긴 코트와 수첩");
  const before = currentDesignFields(h);
  for (const [key, option] of [["gender", "female"], ["age", "twenties"], ["hairColor", "silver"],
    ["eyeColor", "other"], ["height", "170s"], ["build", "athletic"]]) h.fire(`trait-${key}-${option}`, "click");
  assert.equal(h.el["trait-eyeColor-custom"].focused, true);
  h.fire("trait-eyeColor-custom", "input", "왼쪽은 녹색, 오른쪽은 금색");
  h.fire("build-design-request", "click"); h.fire("copy-design-request", "click"); await settle();
  const text = h.state.copied.at(-1);
  for (const expected of ["성별: 여성", "나이대: 20대", "머리색: 은발", "눈동자색: 왼쪽은 녹색, 오른쪽은 금색",
    "키: 170cm 이상 180cm 미만", "체격: 탄탄한 체형", "손으로 적은 인물", "긴 코트와 수첩"]) assert.ok(text.includes(expected), expected);
  assert.deepEqual(currentDesignFields(h), before);
  assert.equal(h.el["trait-gender-female"].getAttribute("aria-pressed"), "true");
  assert.equal(h.el["trait-gender-unset"].getAttribute("aria-pressed"), "false");
  assert.match(h.el["prompt-appearance-count"].textContent, /버튼으로 선택한 조건 포함/);
  assert.equal(h.state.paidSubmissions, 0);
});

test("switching and clearing basic conditions removes hidden custom text but preserves manual content", () => {
  const h = setup(); h.importContext(importedContext());
  const before = currentDesignFields(h);
  h.fire("trait-hairColor-other", "click"); h.fire("trait-hairColor-custom", "input", "청록색 <script>색상</script>");
  h.fire("trait-hairColor-black", "click"); h.fire("build-design-request", "click");
  assert.ok(h.el["design-request-output"].value.includes("머리색: 흑발"));
  assert.equal(h.el["design-request-output"].value.includes("청록색"), false);
  h.fire("trait-hairColor-other", "click");
  assert.equal(h.el["trait-hairColor-custom"].value, "청록색 <script>색상</script>");
  h.fire("reset-character-traits", "click");
  assert.equal(h.el["trait-hairColor-custom"].value, "");
  assert.equal(h.el["trait-hairColor-unset"].getAttribute("aria-pressed"), "true");
  assert.equal(h.el["trait-hairColor-custom"].disabled, true);
  assert.deepEqual(currentDesignFields(h), before);
  h.fire("build-design-request", "click"); assert.equal(h.el["design-request-output"].value.includes(Traits.BLOCK_LABEL), false);
});

test("empty and overlong other inputs cannot copy stale requests, call Gemini or generate a prompt", async () => {
  const service = fakeDesignService(async value => apiResult(value)), h = setup({ designService: service });
  h.importContext(importedContext()); h.fire("prompt-target", "input", "성인 기록관");
  h.fire("build-design-request", "click"); h.fire("local-prompt-form", "submit");
  const original = h.el["local-prompt-output"].value;
  h.fire("trait-age-other", "click");
  for (const value of ["", "가".repeat(81)]) {
    h.fire("trait-age-custom", "input", value);
    assert.equal(h.el["character-traits-error"].hidden, false);
    for (const id of ["copy-design-request", "build-design-request", "recommend-design-api", "copy-local-prompt", "apply-local-prompt"]) assert.equal(h.el[id].disabled, true, id);
    h.fire("recommend-design-api", "click"); h.fire("local-prompt-form", "submit"); h.fire("copy-design-request", "click"); await settle();
    assert.equal(service.calls.length, 0); assert.equal(h.state.copied.length, 0);
    assert.equal(h.el["trait-age-custom"].value, value);
    assert.equal(h.el["local-prompt-output"].value, original);
    assert.throws(() => h.getFields());
  }
  h.fire("trait-age-custom", "input", "성인, 실제 나이는 240세");
  assert.equal(h.el["build-design-request"].disabled, false);
  assert.equal(h.el["character-traits-error"].hidden, true);
  h.fire("build-design-request", "click"); assert.match(h.el["design-request-output"].value, /나이대: 성인, 실제 나이는 240세/);
});

test("condition changes cancel pending recommendations and never accept a late result", async () => {
  const pending = deferred(), service = fakeDesignService(() => pending.promise), h = setup({ designService: service });
  h.importContext(importedContext()); h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 1);
  h.fire("trait-gender-female", "click");
  assert.equal(service.calls[0].signal.aborted, true);
  h.fire("trait-gender-unset", "click");
  pending.resolve(apiResult(service.calls[0])); await settle();
  assert.equal(h.el["design-results"].hidden, true);
  assert.equal(h.el["design-response-input"].value, "");
});

test("selected conditions reach Gemini desired inputs without changing reusable source files", async () => {
  const store = fakeContextStore(), service = fakeDesignService(async value => apiResult(value));
  const h = setup({ contextStore: store, designService: service }); h.importContext(importedContext());
  h.fire("trait-gender-female", "click"); h.fire("recommend-design-api", "click"); await settle();
  h.fire("trait-gender-male", "click"); h.fire("trait-height-other", "click"); h.fire("trait-height-custom", "input", "172~178cm");
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 2);
  const requests = service.calls.map(value => Design.buildRequest(value.fields, { sources: value.sources, count: value.count, creativity: value.creativity }));
  assert.equal(requests[0].contextText, requests[1].contextText);
  assert.notEqual(requests[0].requestId, requests[1].requestId);
  assert.match(requests[1].fileRequestText, /성별: 남성/);
  assert.match(requests[1].fileRequestText, /키: 172~178cm/);
  assert.equal(JSON.stringify(store.state.saved).includes(Traits.BLOCK_LABEL), false);
  assert.ok(service.calls.every(value => value.reuseContext));
});

test("reviewed candidates, final image prompts and JSON exports retain selected conditions", async () => {
  const service = fakeDesignService(async value => apiResult(value)), h = setup({ designService: service, download: async () => 77 });
  h.importContext(importedContext()); h.fire("trait-age-thirties", "click"); h.fire("trait-hairColor-silver", "click");
  h.fire("recommend-design-api", "click"); await settle(); chooseDesign(h); h.fire("apply-design-candidate", "click");
  h.fire("local-prompt-form", "submit");
  assert.match(h.el["local-prompt-output"].value, /나이대: 30대/); assert.match(h.el["local-prompt-output"].value, /머리색: 은발/);
  h.fire("apply-local-prompt", "click");
  assert.equal(h.el["image-prompt"].value, h.el["local-prompt-output"].value);
  h.fire("export-character-json", "click"); await settle();
  assert.equal(h.state.downloads.length, 1);
  const exported = JSON.parse(await h.state.blobs[0].blob.text());
  assert.match(exported.fields.target, /나이대: 30대/); assert.match(exported.fields.appearance, /머리색: 은발/);
  assert.equal(exported.imagePrompt, h.el["local-prompt-output"].value);
  assert.equal(h.state.paidSubmissions, 0);
});

test("manual text plus chosen conditions still obey combined field limits without truncation", () => {
  const h = setup(); h.importContext(importedContext());
  const original = "가".repeat(590); h.fire("prompt-appearance", "input", original);
  h.fire("trait-hairColor-other", "click"); h.fire("trait-hairColor-custom", "input", "은빛에 청록색 그라데이션");
  h.fire("build-design-request", "click");
  assert.match(h.el["design-status"].textContent, /600자/);
  assert.match(h.el["prompt-appearance-count"].textContent, /한도 초과/);
  assert.equal(h.el["prompt-appearance"].value, original);
  assert.equal(h.el["trait-hairColor-custom"].value, "은빛에 청록색 그라데이션");
});

test("Gemini reference mode saves only sources and reopens them without draft restore, image download or API calls", async () => {
  const store = fakeContextStore(), service = fakeDesignService(async value => ({ ...apiResult(value),
    context: { mode: "file", reused: false, expiresAt: 1796800000000 } }));
  const first = setup({ contextStore: store, designService: service });
  await settle(); first.importContext(importedContext());
  first.fire("prompt-target", "input", "이 값은 영구 저장하지 않는 새 캐릭터 초안");
  first.fire("recommend-design-api", "click");
  assert.equal(first.el["design-reuse-context"].disabled, true);
  assert.equal(first.el["forget-design-context"].disabled, true);
  await settle();
  assert.equal(service.calls[0].reuseContext, true);
  assert.deepEqual(Object.keys(store.state.writes[0].fields), ["episode", "concept", "worldbook", "character", "recommendedProfile"]);
  assert.equal(JSON.stringify(store.state.saved).includes("영구 저장하지 않는"), false);
  assert.match(first.el["design-context-status"].textContent, /새 Gemini 참조 파일/);
  assert.match(first.el["design-context-status"].textContent, /만료/);
  first.pagehide();
  const reopened = setup({ contextStore: store, designService: service });
  await settle();
  assert.equal(reopened.el["prompt-concept"].value, importedContext().fields.concept);
  assert.equal(reopened.el["prompt-target"].value, "");
  assert.equal(reopened.el["design-response-input"].value, "");
  assert.equal(reopened.el["local-prompt-output"].value, "");
  assert.equal(reopened.state.imageImports.length, 1);
  assert.equal(reopened.state.imageImports[0].options.load, false);
  assert.equal(service.calls.length, 1);
  assert.match(reopened.el["design-context-status"].textContent, /다음 추천 버튼/);
  reopened.fire("build-design-request", "click");
  assert.match(reopened.el["design-request-output"].value, /불러온 도시/);
});

test("restored settings report remote reuse and edited settings reach the next request unchanged", async () => {
  const store = fakeContextStore({ savedAt: 1796700000000, context: importedContext() });
  const service = fakeDesignService(async value => ({ ...apiResult(value),
    context: { mode: "file", reused: true, expiresAt: 1796800000000 } }));
  const h = setup({ contextStore: store, designService: service }); await settle();
  h.fire("recommend-design-api", "click"); await settle();
  assert.match(h.el["design-context-status"].textContent, /이전에 업로드한 설정 파일을 재사용/);
  h.fire("prompt-character", "input", "사용자가 새로 고친 등장인물 설정 전체");
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls[1].fields.character, "사용자가 새로 고친 등장인물 설정 전체");
  assert.equal(store.state.saved.context.fields.character, service.calls[1].fields.character);
});

test("source restore yields to edits, incoming context and closing the page while storage is pending", async () => {
  for (const action of ["edit", "import", "close", "clear-input"]) {
    const pending = deferred();
    const store = { createStore: () => ({ load: () => pending.promise }) };
    const h = setup({ contextStore: store });
    if (action === "edit" || action === "clear-input") {
      h.fire("prompt-concept", "input", "새로 입력한 설정");
      if (action === "clear-input") h.fire("prompt-concept", "input", "");
    } else if (action === "import") h.importContext(importedContext({ fields: { concept: "새 프로필", worldbook: "", character: "" } }));
    else h.pagehide();
    pending.resolve({ savedAt: 1796700000000, context: importedContext() }); await settle();
    assert.equal(h.el["prompt-concept"].value, action === "edit" ? "새로 입력한 설정" : action === "import" ? "새 프로필" : "");
  }
  const store = fakeContextStore({ savedAt: 1796700000000, context: importedContext() });
  const h = setup({ contextStore: store, hash: "#character-context=new-handoff" }); await settle();
  assert.equal(store.state.loads, 0); assert.equal(h.el["prompt-concept"].value, "");
});

test("source storage failure stops remote reuse without silently falling back to inline settings", async () => {
  const store = { createStore: () => ({ async load() { return null; }, async save() { throw new Error("private provider text"); } }) };
  const service = fakeDesignService(async value => apiResult(value)), h = setup({ contextStore: store, designService: service });
  h.importContext(importedContext()); h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 0);
  assert.match(h.el["design-context-status"].textContent, /요청을 시작하지 않았습니다/);
  assert.equal(h.el["design-context-status"].textContent.includes("private"), false);
  assert.equal(h.el["copy-design-request"].disabled, false);
  h.el["design-reuse-context"].checked = false; h.fire("design-reuse-context", "change");
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 1); assert.equal(service.calls[0].reuseContext, false);
});

test("forgetting the saved source keeps current inputs, disables reuse and blocks late restoration", async () => {
  const pending = deferred(), store = fakeContextStore();
  const original = store.createStore(); store.createStore = () => ({ ...original, load: () => pending.promise });
  const h = setup({ contextStore: store });
  h.fire("prompt-target", "input", "작성 중인 새 인물");
  h.fire("forget-design-context", "click"); await settle();
  pending.resolve({ savedAt: 1796700000000, context: importedContext() }); await settle();
  assert.equal(store.state.clears, 1); assert.equal(h.el["design-reuse-context"].checked, false);
  assert.equal(h.el["prompt-target"].value, "작성 중인 새 인물"); assert.equal(h.el["prompt-concept"].value, "");
  assert.match(h.el["design-context-status"].textContent, /Google에 업로드한 파일은 원래 만료/);
});

test("quota failure keeps a copyable prompt and manual JSON route with no retry or automatic clipboard action", async () => {
  const service = fakeDesignService(async () => { throw Object.assign(new Error("secret-key response"), { code: "RATE_LIMIT" }); });
  const h = setup({ designService: service }); h.importContext(importedContext());
  const manualDetails = { tagName: "DETAILS", open: false, parentElement: null };
  h.el["design-response-input"].parentElement = manualDetails;
  const before = currentDesignFields(h);
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 1);
  assert.deepEqual(currentDesignFields(h), before);
  assert.equal(h.el["design-api-fallback"].hidden, false);
  assert.equal(manualDetails.open, true, "the manual JSON alternative must be visible after quota failure");
  assert.match(h.el["design-api-status"].textContent, /요청 한도.*자동 재시도.*추천 요청문 복사/);
  assert.equal(h.el["design-api-status"].textContent.includes("secret-key"), false);
  assert.deepEqual(h.state.copied, []);
  assert.equal(h.el["copy-design-request"].disabled, false);
  h.fire("copy-design-request", "click"); await settle();
  assert.deepEqual(h.state.copied, [h.el["design-request-output"].value]);
  parseDesign(h, apiResult(service.calls[0]).response);
  chooseDesign(h); h.fire("apply-design-candidate", "click");
  assert.match(h.el["prompt-target"].value, /항구 기록관/);
  assert.equal(service.calls.length, 1);
});

test("missing key and unsanitized exceptions never expose raw errors and still leave manual handoff usable", async () => {
  for (const code of ["KEY_REQUIRED", undefined]) {
    const service = fakeDesignService(async () => { throw Object.assign(new Error("private-api-key-and-request"), { code }); });
    const h = setup({ designService: service }); h.importContext(importedContext());
    h.fire("recommend-design-api", "click"); await settle();
    assert.equal(h.el["design-api-fallback"].hidden, false);
    assert.equal(h.el["copy-design-request"].disabled, false);
    assert.equal(h.el["design-api-status"].textContent.includes("private-api-key"), false);
    if (code) assert.match(h.el["design-api-status"].textContent, /키를 먼저 등록/);
  }
});

test("edits and replaced imports cancel recommendation requests and discard late replies even after reverting inputs", async () => {
  for (const edit of [
    h => h.fire("prompt-target", "input", "새로 원하는 인물"),
    h => h.fire("prompt-worldbook", "input", "변경된 세계관"),
    h => { const old = h.el["prompt-concept"].value; h.fire("prompt-concept", "input", "변경"); h.fire("prompt-concept", "input", old); },
    h => h.fire("design-count", "change", "5"),
    h => h.fire("design-response-input", "input", "직접 편집 중인 JSON"),
    h => { h.importContext(importedContext({ fields: { concept: "다른 설정", worldbook: "", character: "" } })); h.fire("apply-imported-context", "click"); }
  ]) {
    const pending = deferred(), service = fakeDesignService(() => pending.promise), h = setup({ designService: service });
    h.importContext(importedContext()); h.fire("recommend-design-api", "click");
    edit(h);
    const before = currentDesignFields(h), pasted = h.el["design-response-input"].value;
    assert.equal(service.calls[0].signal.aborted, true);
    pending.resolve(apiResult(service.calls[0])); await settle();
    assert.deepEqual(currentDesignFields(h), before);
    assert.equal(h.el["design-response-input"].value, pasted);
    assert.equal(h.el["design-results"].hidden, true);
    assert.match(h.el["design-api-status"].textContent, /늦게 도착하는 결과는 적용하지 않습니다/);
  }
});

test("cancel and pagehide abort pending recommendations, suppress late errors, and keep the request text", async () => {
  for (const close of [false, true]) {
    const pending = deferred(), service = fakeDesignService(() => pending.promise), h = setup({ designService: service, workspace: true });
    h.importContext(importedContext()); h.fire("recommend-design-api", "click");
    const request = h.el["design-request-output"].value;
    h.fire("workflow-mode", "change", "image");
    assert.equal(h.el["workflow-mode"].value, "prompt");
    assert.equal(h.el["prompt-workflow"].hidden, false);
    assert.equal(h.state.workspaceModes.at(-1), "prompt", "navigation must preserve the active recommendation's mode");
    if (close) h.pagehide(); else h.fire("cancel-design-api", "click");
    const status = h.el["design-api-status"].textContent;
    assert.equal(service.calls[0].signal.aborted, true);
    pending.reject(new Error("late secret response")); await settle();
    assert.equal(h.el["design-api-status"].textContent, status);
    assert.equal(h.el["design-request-output"].value, request);
    assert.equal(h.el["design-results"].hidden, true);
    assert.equal(h.el["recommend-design-api"].disabled, close);
  }
});

test("invalid and wrong-request service replies preserve editable JSON and enable manual fallback", async () => {
  for (const invalid of ["{", JSON.stringify({ requestId: "wrong" })]) {
    const service = fakeDesignService(async value => ({ ...apiResult(value), text: invalid }));
    const h = setup({ designService: service }); h.importContext(importedContext());
    h.fire("design-response-input", "input", "사용자가 보존한 JSON");
    h.fire("recommend-design-api", "click"); await settle();
    assert.equal(h.el["design-response-input"].value, "사용자가 보존한 JSON");
    assert.equal(h.el["design-results"].hidden, true);
    assert.equal(h.el["design-api-fallback"].hidden, false);
    assert.equal(h.el["copy-design-request"].disabled, false);
  }
});

test("editable candidate fields clean combined proposal markers and reach prompt and JSON only after apply", async () => {
  const h = setup({ download: async () => 91, designService: fakeDesignService(apiResult) }), { response } = prepareDesign(h);
  parseDesign(h, response); chooseDesign(h);
  const pasted = h.el["design-response-input"].value, before = currentDesignFields(h);
  const edits = {
    title: "[창작 제안] 별빛 지도 제작자", target: "이름: 다온\n역할: 창작 활동을 하는 기록관",
    appearance: "(창작제안) 은빛 머리와 초록 코트", personality: "※창작 제안※ 제안을 신중히 검토하는 성격",
    ability: "[창작제안] 별을 관측한다. 흐린 날에는 사용할 수 없다.",
    scene: "저녁의 항구", constraints: "총기 제외"
  };
  assert.equal(h.el["design-editor"].hidden, false);
  assert.equal(h.el["design-editor"].disabled, false);
  for (const [key, value] of Object.entries(edits)) h.fire(`design-edit-${key}`, "input", value);
  assert.deepEqual(currentDesignFields(h), before);
  assert.equal(h.el["design-edit-appearance"].value, edits.appearance, "typing does not move the caret by replacing text");
  assert.equal(h.el["design-response-input"].value, pasted);
  assert.equal(h.el["apply-design-candidate"].disabled, false);
  h.fire("apply-design-candidate", "click");
  await settle();
  assert.equal(h.el["prompt-appearance"].value, "은빛 머리와 초록 코트");
  assert.equal(h.el["recommendation-appearance"].value, h.el["prompt-appearance"].value);
  assert.equal(h.el["recommendation-personality"].value, "제안을 신중히 검토하는 성격");
  assert.match(h.el["prompt-target"].value, /이름: 다온/);
  assert.match(h.el["prompt-target"].value, /성격·말투: 제안을 신중히 검토하는 성격/);
  assert.match(h.el["prompt-target"].value, /능력·특기: 별을 관측한다. 흐린 날에는 사용할 수 없다./);
  assert.equal(h.el["design-response-input"].value, pasted);
  h.fire("local-prompt-form", "submit");
  assert.ok(h.el["local-prompt-output"].value.includes("은빛 머리와 초록 코트"));
  assert.ok(h.el["local-prompt-output"].value.includes("수정한 능력을 연구하는 실습생"));
  h.fire("export-character-json", "click"); await settle();
  assert.equal(h.state.downloads.length, 1);
  const saved = JSON.parse(await h.state.blobs[0].blob.text());
  assert.equal(saved.selectedDesign.title, "별빛 지도 제작자");
  assert.equal(saved.fields.appearance, "은빛 머리와 초록 코트");
  assert.equal(saved.recommendation.personality, "제안을 신중히 검토하는 성격");
  assert.equal(saved.selectedDesign.rationale, "수정한 성격·능력에 맞춰 역할과 배경을 정리했다.");
  assert.equal(h.state.paidSubmissions, 0);
});

test("one candidate edit refreshes the profile preview and opens a fresh editor with only profile fields", async () => {
  const service = fakeDesignService(apiResult);
  const h = setup({ profile: true, designService: service }), { response } = prepareDesign(h);
  response.candidates[0].target = "이름: 하린 1\n역할·직업: 물건의 낙하를 멈추는 실습생\n성격·말투: 이전의 소심한 성격\n능력·특기: 낙하를 잠깐 멈춘다.\n목표·배경: 고향에서 접시를 살려 낸 뒤 물건을 띄우는 연구를 시작했다.";
  response.candidates[0].scene = "떨어지는 접시를 공중에 멈추는 모습";
  parseDesign(h, response); chooseDesign(h);
  h.fire("apply-design-candidate", "click");
  h.fire("profile-prepare", "click"); await settle();
  assert.equal(h.el["profile-apply"].disabled, false);
  const personality = "솔직하고 다정한 존댓말", ability = "화염 마법. 넓은 범위에 강하지만 세밀한 조절은 어렵다.";
  h.fire("design-edit-personality", "input", personality);
  h.fire("design-edit-ability", "input", ability);
  h.fire("apply-design-candidate", "click");
  await settle();
  assert.equal(h.el["profile-apply"].disabled, false, "apply reacquires a fresh target for the rewritten character");
  assert.equal(h.state.profileMessages.length, 1, "applying a candidate does not write to Zeta");
  for (const value of [personality, ability]) assert.ok(h.el["prompt-target"].value.includes(value));
  assert.equal(h.el["design-edit-target"].value, h.el["prompt-target"].value);
  assert.equal(h.el["recommendation-personality"].value, personality);
  assert.equal(h.el["recommendation-ability"].value, ability);
  assert.equal(service.revisionCalls.length, 1);
  assert.match(h.el["prompt-target"].value, /목표·배경: 새 능력을 안전하게/);
  assert.doesNotMatch(h.el["profile-draft-description"].value, /낙하|접시|물건을 띄우/);
  assert.match(h.el["profile-draft-description"].value, /화염 마법/);
  assert.equal(h.el["profile-draft-name"].value, "하린 1");
  const description = h.el["profile-draft-description"].value;
  for (const value of [personality, ability]) assert.ok(description.includes(value));
  assert.doesNotMatch(description, /소심한|낙하|잉크와 필체|실패를 숨기지/);
  assert.doesNotMatch(description, /\[장면·구도\]|\[유지 조건\]/);
  const fieldsBeforeProfile = currentDesignFields(h), jsonBeforeProfile = h.el["design-response-input"].value;
  h.fire("profile-apply", "click"); await settle();
  assert.equal(h.state.profileMessages.length, 3);
  assert.deepEqual(h.state.profileMessages[1], { type: "ZETA_PROFILE_EDITOR_OPEN" });
  assert.deepEqual(h.state.profileMessages[2], { type: "ZETA_PROFILE_EDITOR_APPLY", token: "prepared-editor-1",
    draft: { name: "하린 1", description } });
  assert.deepEqual(currentDesignFields(h), fieldsBeforeProfile, "profile export retains scene, constraints and source context in the character workspace");
  assert.equal(h.el["design-response-input"].value, jsonBeforeProfile);
  const applied = h.el["prompt-target"].value;
  h.fire("apply-design-candidate", "click");
  assert.equal(h.el["prompt-target"].value, applied, "repeated application does not append duplicate traits");
  assert.equal(service.revisionCalls.length, 1, "unchanged application does not call Gemini twice");
  assert.equal(h.state.paidSubmissions, 0);
});

test("combined trait overflow leaves all existing character fields and recommendation intact", () => {
  const h = setup(), { response } = prepareDesign(h);
  parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
  const before = currentDesignFields(h), previous = h.el["recommendation-ability"].value;
  const longTarget = "목표·배경: " + "가".repeat(1170);
  h.fire("design-edit-target", "input", longTarget);
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  assert.match(h.el["design-editor-status"].textContent, /성격·능력을 반영한.*1,200/);
  h.fire("apply-design-candidate", "click");
  assert.deepEqual(currentDesignFields(h), before);
  assert.equal(h.el["recommendation-ability"].value, previous);
  assert.equal(h.el["design-edit-target"].value, longTarget);
});

test("revision failures preserve drafts and allow the same one-character request through manual JSON", async () => {
  const service = fakeDesignService(apiResult, async () => { throw Object.assign(new Error("private error"), { code: "KEY_REQUIRED" }); });
  const h = setup({ profile: true, designService: service }), { response } = prepareDesign(h);
  parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
  h.fire("profile-prepare", "click"); await settle();
  const before = currentDesignFields(h), profile = h.el["profile-draft-description"].value;
  h.fire("design-edit-ability", "input", "화염 마법");
  h.fire("apply-design-candidate", "click"); await settle();
  assert.equal(service.revisionCalls.length, 1);
  assert.deepEqual(currentDesignFields(h), before);
  assert.equal(h.el["profile-draft-description"].value, profile);
  assert.equal(h.el["design-edit-ability"].value, "화염 마법");
  assert.match(h.el["design-revision-status"].textContent, /Google API 키/);
  assert.doesNotMatch(h.el["design-revision-status"].textContent, /private/);
  h.fire("copy-design-revision", "click"); await settle();
  assert.equal(h.state.copied[0], h.el["design-revision-request"].value);
  const output = revisionApiResult(service.revisionCalls[0]);
  h.fire("design-revision-response", "input", output.text);
  h.fire("apply-design-revision", "click");
  assert.match(h.el["prompt-target"].value, /새 능력을 안전하게/);
  assert.match(h.el["profile-draft-description"].value, /화염 마법/);
  assert.equal(service.revisionCalls.length, 1);
  assert.equal(h.state.profileMessages.length, 1, "no automatic write to the external profile");
});

test("revision blocks duplicates and ignores late results after cancellation, edits, selection and closing", async () => {
  for (const action of ["cancel", "edit", "source", "profile", "prepare-profile", "candidate", "close"]) {
    const pending = deferred(), service = fakeDesignService(apiResult, () => pending.promise);
    const h = setup({ profile: true, designService: service }), { response } = prepareDesign(h);
    parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
    h.fire("profile-prepare", "click"); await settle();
    const before = currentDesignFields(h);
    h.fire("design-edit-ability", "input", "화염 마법");
    h.fire("apply-design-candidate", "click"); h.fire("apply-design-candidate", "click");
    assert.equal(service.revisionCalls.length, 1);
    assert.deepEqual(currentDesignFields(h), before);
    if (action === "cancel") h.fire("cancel-design-revision", "click");
    if (action === "edit") { h.fire("design-edit-ability", "input", "얼음 마법"); h.fire("design-edit-ability", "input", "화염 마법"); }
    if (action === "source") h.fire("prompt-concept", "input", "새로운 세계관");
    if (action === "profile") h.fire("profile-draft-description", "input", "요청 중 직접 편집한 프로필");
    if (action === "prepare-profile") { h.fire("profile-prepare", "click"); await settle(); }
    if (action === "candidate") chooseDesign(h, "candidate-2");
    if (action === "close") h.pagehide();
    assert.equal(service.revisionCalls[0].signal.aborted, true);
    const preserved = currentDesignFields(h), preview = h.el["profile-draft-description"].value;
    pending.resolve(revisionApiResult(service.revisionCalls[0])); await settle();
    assert.deepEqual(currentDesignFields(h), preserved);
    assert.equal(h.el["profile-draft-description"].value, preview);
  }
});

test("invalid or oversized revisions never partially replace character fields or profile previews", async () => {
  for (const invalid of ["json", "locked", "profile-limit"]) {
    const service = fakeDesignService(apiResult, value => {
      const result = revisionApiResult(value), response = JSON.parse(result.text);
      if (invalid === "json") return { ...result, text: "{" };
      if (invalid === "locked") response.candidates[0].ability = "원하지 않은 능력";
      if (invalid === "profile-limit") response.candidates[0].appearance = "가".repeat(600);
      if (invalid === "profile-limit") response.candidates[0].target += "\n추가 배경: " + "나".repeat(500);
      return { ...result, text: JSON.stringify(response) };
    });
    const h = setup({ profile: true, designService: service }), { response } = prepareDesign(h);
    parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
    h.fire("profile-prepare", "click"); await settle();
    const before = currentDesignFields(h), preview = h.el["profile-draft-description"].value;
    h.fire("design-edit-ability", "input", "화염 마법");
    h.fire("apply-design-candidate", "click"); await settle();
    assert.deepEqual(currentDesignFields(h), before);
    assert.equal(h.el["profile-draft-description"].value, preview);
    assert.equal(h.el["design-edit-ability"].value, "화염 마법");
    assert.equal(h.el["design-revision-result"].hidden, false);
  }
});

test("long image-only revision fields stay in the character workspace but are excluded from profile opening and filling", async () => {
  const scene = "이미지 전용 장면: " + "나".repeat(480), constraints = "이미지 전용 제외: " + "다".repeat(480);
  const service = fakeDesignService(apiResult, value => {
    const result = revisionApiResult(value), response = JSON.parse(result.text);
    response.candidates[0].scene = scene; response.candidates[0].constraints = constraints;
    return { ...result, text: JSON.stringify(response) };
  });
  const h = setup({ profile: true, designService: service }), { response } = prepareDesign(h);
  parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
  h.fire("design-edit-ability", "input", "화염 마법"); h.fire("apply-design-candidate", "click"); await settle();
  assert.equal(h.el["prompt-scene"].value, scene);
  assert.equal(h.el["prompt-constraints"].value, constraints);
  assert.match(h.el["profile-draft-description"].value, /화염 마법/);
  assert.ok(h.el["profile-draft-description"].value.length < 1000);
  assert.doesNotMatch(h.el["profile-draft-description"].value, /이미지 전용|\[장면·구도\]|\[유지 조건\]/);
  const before = currentDesignFields(h), rawJSON = h.el["design-response-input"].value;
  h.fire("profile-apply", "click"); await settle();
  assert.deepEqual(h.state.profileMessages.map(message => message.type), ["ZETA_PROFILE_EDITOR_OPEN", "ZETA_PROFILE_EDITOR_APPLY"]);
  assert.doesNotMatch(h.state.profileMessages[1].draft.description, /이미지 전용/);
  assert.deepEqual(currentDesignFields(h), before);
  assert.equal(h.el["design-response-input"].value, rawJSON);
  assert.equal(h.state.paidSubmissions, 0);
});

test("saved revised candidates reopen without repeated AI calls and further ability edits revise again", async () => {
  const store = workingDraftStore(), service = fakeDesignService(apiResult);
  const h = setup({ profile: true, designService: service, draftStore: store.module }); await settle();
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-ability", "input", "화염 마법");
  h.fire("apply-design-candidate", "click"); await settle(); await h.flushDraft();
  assert.equal(store.data[DraftStore.STORAGE_KEY].snapshot.design.revisions.length, 1);
  const reopened = setup({ profile: true, designService: service, draftStore: store.module }); await settle();
  assert.match(reopened.el["profile-draft-description"].value, /화염 마법/);
  assert.match(reopened.el["design-selected-preview"].textContent, /수정한 성격·능력에 맞춰/);
  reopened.fire("apply-design-candidate", "click"); await settle();
  assert.equal(service.revisionCalls.length, 1);
  reopened.fire("design-edit-ability", "input", "얼음 마법");
  reopened.fire("apply-design-candidate", "click"); await settle();
  assert.equal(service.revisionCalls.length, 2);
  assert.match(reopened.el["profile-draft-description"].value, /얼음 마법/);
  assert.doesNotMatch(reopened.el["profile-draft-description"].value, /화염 마법/);
});

test("candidate-specific edits survive switching and reset restores only the selected editor", () => {
  const h = setup(), { response } = prepareDesign(h);
  parseDesign(h, response); chooseDesign(h);
  const before = currentDesignFields(h);
  h.fire("design-edit-appearance", "input", "직접 고른 흰 코트");
  chooseDesign(h, "candidate-2");
  h.fire("design-edit-personality", "input", "단호하게 거절하는 성격");
  chooseDesign(h, "candidate-1");
  assert.equal(h.el["design-edit-appearance"].value, "직접 고른 흰 코트");
  h.fire("reset-design-edits", "click");
  assert.equal(h.el["design-edit-appearance"].value, response.candidates[0].appearance);
  chooseDesign(h, "candidate-2");
  assert.equal(h.el["design-edit-personality"].value, "단호하게 거절하는 성격");
  assert.deepEqual(currentDesignFields(h), before);
  h.fire("build-design-request", "click");
  parseDesign(h, response); chooseDesign(h, "candidate-2");
  assert.equal(h.el["design-edit-personality"].value, response.candidates[1].personality);
});

test("invalid candidate edits cannot partially replace the character and stale sources disable the preserved editor", () => {
  const h = setup(), { response } = prepareDesign(h);
  parseDesign(h, response); chooseDesign(h);
  const before = currentDesignFields(h);
  h.fire("design-edit-appearance", "input", "가".repeat(601));
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  assert.match(h.el["design-edit-appearance-count"].textContent, /한도 초과/);
  h.fire("apply-design-candidate", "click");
  assert.deepEqual(currentDesignFields(h), before);
  h.fire("design-edit-appearance", "input", "새로운 외형");
  h.fire("design-edit-ability", "input", "[창작 제안]");
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  h.fire("apply-design-candidate", "click");
  assert.deepEqual(currentDesignFields(h), before);
  h.fire("design-edit-ability", "input", "길 찾기");
  assert.equal(h.el["apply-design-candidate"].disabled, false);
  h.fire("prompt-concept", "input", "변경된 세계관");
  assert.equal(h.el["design-editor"].disabled, true);
  assert.equal(h.el["design-edit-appearance"].value, "새로운 외형");
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  h.fire("apply-design-candidate", "click");
  assert.equal(h.el["prompt-appearance"].value, before.appearance);
});

test("completed editor changes clean labels while preserving separate words and never mutate pasted JSON", () => {
  const h = setup(), { response } = prepareDesign(h);
  response.candidates[0].appearance = "[창작 제안] 검은 머리";
  parseDesign(h, response); chooseDesign(h);
  assert.equal(h.el["design-edit-appearance"].value, "검은 머리");
  const originalJson = h.el["design-response-input"].value;
  h.fire("design-edit-target", "input", "(창작제안) 창작을 좋아하며 제안에 귀 기울인다.");
  h.fire("design-edit-target", "change");
  assert.equal(h.el["design-edit-target"].value, "창작을 좋아하며 제안에 귀 기울인다.");
  assert.equal(h.el["design-response-input"].value, originalJson);
});

test("manual recommendation and clipboard fallback reveal collapsed fields without changing their contents", async () => {
  const h = setup({ workspace: true, clipboardFailure: true });
  const jsonDetails = { tagName: "DETAILS", open: false, parentElement: null };
  h.el["design-response-input"].parentElement = jsonDetails;
  prepareDesign(h);
  assert.equal(jsonDetails.open, true);
  assert.equal(h.state.workspaceOpens.at(-1), "character");
  const request = h.el["design-request-output"].value;
  const outer = { tagName: "DETAILS", open: false, parentElement: null };
  const inner = { tagName: "DETAILS", open: false, parentElement: outer };
  h.el["design-request-output"].parentElement = inner;
  h.fire("copy-design-request", "click"); await settle();
  assert.equal(inner.open, true); assert.equal(outer.open, true);
  assert.equal(h.el["design-request-output"].focused, true);
  assert.equal(h.el["design-request-output"].selected, true);
  assert.equal(h.el["design-request-output"].value, request);
  assert.equal(h.state.paidSubmissions, 0);

  h.build();
  const prompt = h.el["local-prompt-output"].value;
  inner.open = outer.open = false;
  h.el["local-prompt-output"].parentElement = inner;
  h.fire("copy-local-prompt", "click"); await settle();
  assert.equal(inner.open, true); assert.equal(outer.open, true);
  assert.equal(h.state.workspaceOpens.at(-1), "image");
  assert.equal(h.el["local-prompt-output"].value, prompt);
  assert.equal(h.el["local-prompt-output"].focused, true);
  assert.equal(h.state.paidSubmissions, 0);
});

test("clearing only a recommendation request preserves its AI JSON and candidate edits after draft restoration", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "보존할 은빛 단발과 남색 코트");
  h.fire("image-prompt", "input", "별도로 작성한 API 이미지 요청");
  const fields = currentDesignFields(h), json = h.el["design-response-input"].value;
  assert.equal(h.canClearOutput("design-request-output"), true);
  assert.equal(h.clearOutput("design-request-output"), true);
  assert.equal(h.el["design-request-output"].value, "");
  assert.equal(h.el["copy-design-request"].disabled, true);
  assert.equal(h.canClearOutput("design-request-output"), false);
  assert.equal(h.clearOutput("design-request-output"), false);
  assert.deepEqual(currentDesignFields(h), fields);
  assert.equal(h.el["design-response-input"].value, json);
  assert.equal(h.el["design-edit-appearance"].value, "보존할 은빛 단발과 남색 코트");
  assert.equal(h.el["apply-design-candidate"].disabled, false);
  h.fire("copy-design-request", "click"); await settle();
  assert.deepEqual(h.state.copied, []);
  await h.flushDraft(); h.pagehide(); await settle();
  assert.equal(store.data[DraftStore.STORAGE_KEY].snapshot.design.requestOutputCleared, true);
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["design-request-output"].value, "");
  assert.equal(restored.el["copy-design-request"].disabled, true);
  assert.equal(restored.el["design-response-input"].value, json);
  assert.equal(restored.el["design-edit-appearance"].value, "보존할 은빛 단발과 남색 코트");
  assert.equal(restored.el["apply-design-candidate"].disabled, false);
  assert.equal(restored.el["image-prompt"].value, "별도로 작성한 API 이미지 요청");
  restored.fire("copy-design-request", "click"); await settle();
  assert.deepEqual(restored.state.copied, []);
  restored.fire("build-design-request", "click");
  assert.ok(restored.el["design-request-output"].value.length);
  assert.equal(restored.el["copy-design-request"].disabled, false);
  await restored.flushDraft();
  assert.equal(store.data[DraftStore.STORAGE_KEY].snapshot.design.requestOutputCleared, false);
});

test("clearing a generated prompt removes its internal copy and export source but preserves editable fields and API text", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module, download: async () => 78 }); await settle();
  h.build(); h.fire("image-prompt", "input", "독립적으로 보존할 이미지 요청문");
  const fields = currentDesignFields(h), appearance = h.el["recommendation-appearance"].value;
  assert.equal(h.canClearOutput("local-prompt-output"), true);
  assert.equal(h.clearOutput("local-prompt-output"), true);
  assert.equal(h.el["local-prompt-output"].value, "");
  assert.equal(h.el["local-prompt-count"].textContent, "0 / 15,000자");
  for (const id of ["copy-local-prompt", "apply-local-prompt", "export-character-json", "export-character-txt"]) {
    assert.equal(h.el[id].disabled, true); h.fire(id, "click");
  }
  await settle();
  assert.deepEqual(h.state.copied, []); assert.deepEqual(h.state.downloads, []);
  assert.deepEqual(currentDesignFields(h), fields);
  assert.equal(h.el["recommendation-appearance"].value, appearance);
  assert.equal(h.el["image-prompt"].value, "독립적으로 보존할 이미지 요청문");
  await h.flushDraft(); h.pagehide(); await settle();
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["local-prompt-output"].value, "");
  assert.equal(restored.el["copy-local-prompt"].disabled, true);
  assert.deepEqual(currentDesignFields(restored), fields);
  assert.equal(restored.el["image-prompt"].value, "독립적으로 보존할 이미지 요청문");
});

test("clearing a revision request keeps the returned JSON and its pending request binding usable", async () => {
  const service = fakeDesignService(apiResult, async () => { throw Object.assign(new Error("unavailable"), { code: "KEY_REQUIRED" }); });
  const h = setup({ designService: service }), { response } = prepareDesign(h);
  parseDesign(h, response); chooseDesign(h); h.fire("apply-design-candidate", "click");
  h.fire("design-edit-ability", "input", "화염 마법");
  h.fire("apply-design-candidate", "click"); await settle();
  const result = revisionApiResult(service.revisionCalls[0]), fields = currentDesignFields(h);
  h.fire("design-revision-response", "input", result.text);
  assert.equal(h.canClearOutput("design-revision-request"), true);
  assert.equal(h.clearOutput("design-revision-request"), true);
  assert.equal(h.el["design-revision-request"].value, "");
  assert.equal(h.el["copy-design-revision"].disabled, true);
  assert.equal(h.el["design-revision-response"].value, result.text);
  assert.equal(h.el["apply-design-revision"].disabled, false);
  assert.deepEqual(currentDesignFields(h), fields);
  h.fire("copy-design-revision", "click"); await settle(); assert.deepEqual(h.state.copied, []);
  h.fire("apply-design-revision", "click");
  assert.match(h.el["prompt-target"].value, /새 능력을 안전하게/);
  assert.match(h.el["recommendation-ability"].value, /화염 마법/);
  assert.equal(service.revisionCalls.length, 1);
});

test("output clear refuses pending restoration, disabled fields, active API jobs and unrecognized fields", async () => {
  const loading = deferred(), pending = setup({ draftStore: { createStore: () => ({ load: () => loading.promise }) } });
  pending.el["local-prompt-output"].value = "아직 복원 전";
  assert.equal(pending.canClearOutput("local-prompt-output"), false);
  assert.equal(pending.clearOutput("local-prompt-output"), false);
  assert.equal(pending.el["local-prompt-output"].value, "아직 복원 전");
  loading.resolve(null); await settle();

  const request = deferred(), service = fakeDesignService(() => request.promise), h = setup({ designService: service });
  h.fire("prompt-episode", "input", "항구에서 기록관을 만난다.");
  h.build(); const generated = h.el["local-prompt-output"].value;
  h.el["local-prompt-output"].disabled = true;
  assert.equal(h.clearOutput("local-prompt-output"), false);
  h.el["local-prompt-output"].disabled = false;
  h.el["generation-form"].setAttribute("aria-busy", "true"); h.el["cancel-request"].disabled = false;
  assert.equal(h.clearOutput("local-prompt-output"), false);
  h.el["generation-form"].setAttribute("aria-busy", "false");
  assert.equal(h.canClearOutput("local-prompt-output"), true);
  assert.equal(h.clearOutput("prompt-target"), false);
  h.fire("recommend-design-api", "click");
  assert.equal(h.clearOutput("local-prompt-output"), false);
  assert.equal(h.clearOutput("design-request-output"), false);
  assert.equal(h.el["local-prompt-output"].value, generated);
  request.resolve(apiResult(service.calls[0])); await settle();
  assert.equal(h.canClearOutput("design-request-output"), true);
  h.pagehide(); assert.equal(h.clearOutput("design-request-output"), false);
});


test("episode-only recommendation carries creativity and evidence, preserves raw text and restores mode", async () => {
  const store = workingDraftStore(), service = fakeDesignService(async value => apiResult(value));
  const h = setup({ draftStore: store.module, designService: service, download: async () => 90 }); await settle();
  const episode = "야간 항구에서 길을 잃은 방문자가 기록관을 만난다.\n서로 처음 보는 사이이다.";
  h.importContext(importedContext({ fields: { episode, concept: "", worldbook: "", character: "" }, sources: [] }));
  h.fire("design-creativity", "change", "faithful");
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls[0].creativity, "faithful");
  assert.equal(service.calls[0].fields.episode, episode);
  assert.match(h.el["design-request-output"].value, /역할|관계/);
  chooseDesign(h); assert.match(h.el["design-selected-preview"].textContent, /추천 근거/);
  h.fire("apply-design-candidate", "click"); h.fire("local-prompt-form", "submit");
  assert.ok(h.el["local-prompt-output"].value.includes(episode));
  h.fire("export-character-json", "click"); await settle();
  const output = JSON.parse(await h.state.blobs[0].blob.text());
  assert.equal(output.fields.episode, episode); assert.equal(output.creativity, "faithful");
  await h.flushDraft();
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["design-creativity"].value, "faithful");
  assert.equal(restored.el["prompt-episode"].value, episode);
  assert.equal(restored.el["design-response-input"].value, h.el["design-response-input"].value);
  assert.equal(restored.el["prompt-target"].value, h.el["prompt-target"].value);
});

test("recommending again never deletes candidate edits on key, quota or network failure", async () => {
  for (const code of ["KEY_REQUIRED", "RATE_LIMIT", "NETWORK"]) {
    const store = workingDraftStore(), service = fakeDesignService(async () => { throw Object.assign(new Error("failure"), { code }); });
    const h = setup({ draftStore: store.module, designService: service }); await settle();
    const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
    h.fire("design-edit-personality", "input", "실패해도 보존할 직접 편집 성격");
    const json = h.el["design-response-input"].value;
    h.fire("recommend-design-api", "click"); await settle();
    assert.equal(h.el["design-edit-personality"].value, "실패해도 보존할 직접 편집 성격");
    assert.equal(h.el["design-response-input"].value, json);
    assert.equal(h.el["design-results"].hidden, false);
    assert.equal(h.el["design-editor"].hidden, false);
    await h.flushDraft();
    const restored = setup({ draftStore: store.module }); await settle();
    assert.equal(restored.el["design-edit-personality"].value, "실패해도 보존할 직접 편집 성격");
    assert.equal(restored.el["design-response-input"].value, json);
  }
});

test("creativity changes cancel late recommendations while retaining old JSON and candidate edits", async () => {
  const pending = deferred(), service = fakeDesignService(() => pending.promise), h = setup({ designService: service });
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "보존할 코트");
  const raw = h.el["design-response-input"].value;
  h.fire("recommend-design-api", "click"); await settle();
  h.fire("design-creativity", "change", "expansive");
  assert.equal(service.calls[0].signal.aborted, true);
  pending.resolve(apiResult(service.calls[0])); await settle();
  assert.equal(h.el["design-response-input"].value, raw);
  assert.equal(h.el["design-edit-appearance"].value, "보존할 코트");
  assert.equal(h.el["apply-design-candidate"].disabled, true);
});

test("legacy applied draft preserves AI edits and permits image rebuild without requiring a new episode recommendation", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "이전 버전에서 수정한 외형"); h.fire("apply-design-candidate", "click");
  await h.flushDraft();
  const record = store.data[DraftStore.STORAGE_KEY], snap = record.snapshot;
  const oldFields = Object.fromEntries(designFieldNames.filter(key => key !== "episode").map(key => [key, snap.fields[key]]));
  const oldDesign = JSON.stringify({ fields: oldFields, sources: snap.context.sources, count: snap.design.count });
  delete snap.fields.episode; delete snap.design.creativity;
  delete snap.design.requestSeed.fields.episode; delete snap.design.requestSeed.creativity;
  snap.design.applied.sourceFingerprint = JSON.stringify([[oldFields.concept, oldFields.worldbook, oldFields.character], snap.context.sources]);
  snap.design.applied.designInputs = oldDesign;
  const rec = JSON.parse(snap.recommendation.inputs); rec[0] = JSON.stringify(JSON.parse(rec[0]).slice(1)); snap.recommendation.inputs = JSON.stringify(rec);
  const raw = snap.design.responseText, target = snap.fields.target;
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["prompt-episode"].value, "");
  assert.equal(restored.el["design-creativity"].value, "balanced");
  assert.equal(restored.el["design-response-input"].value, raw);
  assert.equal(restored.el["design-edit-appearance"].value, "이전 버전에서 수정한 외형");
  assert.equal(restored.el["prompt-target"].value, target);
  restored.fire("local-prompt-form", "submit");
  assert.ok(restored.el["local-prompt-output"].value.includes("이전 버전에서 수정한 외형"), restored.el["local-prompt-status"].textContent);
  restored.fire("build-design-request", "click");
  assert.match(restored.el["design-status"].textContent, /에피소드 내용/);
  assert.equal(restored.el["design-response-input"].value, raw);
});

test("restoration does not rebind stale manual imports merely because requestSeed is null", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  h.importContext(importedContext());
  const response = commonDesign(), id = Design.parseImportedResponse(JSON.stringify(response)).candidates[0].id;
  parseDesign(h, response); chooseDesign(h, id);
  h.fire("prompt-episode", "input", "다른 시대의 다른 사건으로 변경");
  await h.flushDraft();
  const restored = setup({ draftStore: store.module }); await settle();
  assert.equal(restored.el["apply-design-candidate"].disabled, true);
  assert.equal(restored.el["design-response-input"].value, JSON.stringify(response));
});

const recommendationModeKeys = ["target", "appearance", "scene", "constraints"];
const recommendedModes = () => Object.fromEntries(recommendationModeKeys.map(key => [key, "recommend"]));

test("recommendation mode controls enable only the selected manual editor and preserve text across toggles", () => {
  const h = setup();
  for (const key of recommendationModeKeys) {
    const recommend = `design-mode-${key}-recommend`, manual = `design-mode-${key}-manual`;
    const editor = `design-manual-${key}`, wrapper = `${editor}-wrap`;
    assert.equal(h.el[recommend].getAttribute("aria-pressed"), "true", key);
    assert.equal(h.el[manual].getAttribute("aria-pressed"), "false", key);
    assert.equal(h.el[wrapper].hidden, true, key);
    assert.equal(h.el[editor].disabled, true, key);
    h.fire(manual, "click");
    assert.equal(h.el[manual].getAttribute("aria-pressed"), "true", key);
    assert.equal(h.el[recommend].getAttribute("aria-pressed"), "false", key);
    assert.equal(h.el[wrapper].hidden, false, key);
    assert.equal(h.el[editor].disabled, false, key);
    const text = `${key} 직접 입력한 내용\n두 번째 줄`;
    h.fire(editor, "input", text);
    assert.equal(h.el[`prompt-${key}`].value, text, key);
    h.fire(recommend, "click");
    assert.equal(h.el[editor].disabled, true, key);
    assert.equal(h.el[`prompt-${key}`].value, text, key);
    h.fire(manual, "click");
    assert.equal(h.el[editor].value, text, key);
    h.fire(`prompt-${key}`, "input", `${text} 최종 편집`);
    assert.equal(h.el[editor].value, `${text} 최종 편집`, key);
  }
  assert.equal(h.state.paidSubmissions, 0);
});

test("manual field modes reach copied requests and Gemini requests without changing the source", async () => {
  const service = fakeDesignService(async value => apiResult(value)), h = setup({ designService: service });
  const data = importedContext(); h.importContext(data);
  h.fire("design-mode-appearance-manual", "click");
  h.fire("design-manual-appearance", "input", "은발과 회색 코트를 그대로 유지");
  h.fire("design-mode-constraints-manual", "click");
  h.fire("design-manual-constraints", "input", "");
  h.fire("build-design-request", "click");
  const output = h.el["design-request-output"].value;
  const dataText = output.split("--- 참고 자료와 원하는 특성 JSON ---")[1].split("--- 응답 JSON 형식 ---")[0];
  const payload = JSON.parse(dataText);
  const expected = { ...recommendedModes(), appearance: "manual", constraints: "manual" };
  assert.deepEqual(payload.fieldModes, expected);
  assert.equal(payload.desired.appearance, "은발과 회색 코트를 그대로 유지");
  assert.equal(payload.desired.constraints, "");
  h.fire("copy-design-request", "click"); await settle();
  assert.equal(h.state.copied.at(-1), output);
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(service.calls[0].fieldModes)), expected);
  assert.equal(h.el["design-results"].hidden, false, h.el["design-api-status"].textContent);
  assert.equal(h.el["prompt-episode"].value, data.fields.episode);
  assert.equal(h.el["prompt-appearance"].value, "은발과 회색 코트를 그대로 유지");
  assert.equal(h.state.paidSubmissions, 0);
});

test("applying imported candidates changes recommended fields but never overwrites manual fields", () => {
  const h = setup(); h.importContext(importedContext());
  const fixed = {
    target: "이름: 민서\n역할·직업: 내가 정한 조용한 기록관",
    appearance: "  흰 단발\n손목의 검은 리본  ",
    constraints: ""
  };
  for (const [key, text] of Object.entries(fixed)) {
    h.fire(`design-mode-${key}-manual`, "click");
    h.fire(`design-manual-${key}`, "input", text);
  }
  const response = commonDesign(); response.candidates[0].scene = "AI가 추천한 항구의 새벽";
  response.candidates[0].constraints = "외부 결과가 임의로 추가한 조건";
  parseDesign(h, response); chooseDesign(h);
  assert.equal(h.el["apply-design-candidate"].disabled, false);
  h.fire("apply-design-candidate", "click");
  for (const [key, text] of Object.entries(fixed)) {
    assert.equal(h.el[`prompt-${key}`].value, text, key);
    assert.equal(h.el[`design-manual-${key}`].value, text, key);
  }
  assert.equal(h.el["prompt-scene"].value, response.candidates[0].scene);
  assert.equal(h.el["recommendation-appearance"].value, Core.cleanCharacterField("appearance", fixed.appearance));
  assert.equal(h.state.paidSubmissions, 0);
});

test("changing a field mode invalidates copy and cancels late API results without losing existing JSON", async () => {
  const pending = deferred(), service = fakeDesignService(() => pending.promise), h = setup({ designService: service });
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "보존할 직접 편집 외형");
  const raw = h.el["design-response-input"].value;
  h.fire("recommend-design-api", "click"); await settle();
  h.fire("design-mode-scene-manual", "click");
  assert.equal(service.calls[0].signal.aborted, true);
  assert.equal(h.el["copy-design-request"].disabled, true);
  assert.equal(h.el["apply-design-candidate"].disabled, true);
  pending.resolve(apiResult(service.calls[0])); await settle();
  assert.equal(h.el["design-response-input"].value, raw);
  assert.equal(h.el["design-edit-appearance"].value, "보존할 직접 편집 외형");
  assert.equal(h.el["design-mode-scene-manual"].getAttribute("aria-pressed"), "true");
});

test("field mode draft restoration preserves current selections, request modes, AI result and manual text", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  h.importContext(importedContext());
  h.fire("design-mode-appearance-manual", "click");
  h.fire("design-manual-appearance", "input", "초안에 보관할 은빛 단발");
  h.fire("build-design-request", "click");
  parseDesign(h, commonDesign()); chooseDesign(h);
  h.fire("design-edit-personality", "input", "보존할 AI 후보 성격 편집");
  const raw = h.el["design-response-input"].value;
  h.fire("design-mode-scene-manual", "click");
  h.fire("design-manual-scene", "input", "보존할 장면");
  await h.flushDraft();
  const snap = store.data[DraftStore.STORAGE_KEY].snapshot;
  assert.equal(snap.design.fieldModes.appearance, "manual");
  assert.equal(snap.design.fieldModes.scene, "manual");
  assert.equal(snap.design.requestSeed.fieldModes.appearance, "manual");
  assert.equal(snap.design.requestSeed.fieldModes.scene, "recommend");
  const restored = setup({ draftStore: store.module }); await settle();
  for (const key of ["appearance", "scene"]) {
    assert.equal(restored.el[`design-mode-${key}-manual`].getAttribute("aria-pressed"), "true", key);
    assert.equal(restored.el[`design-manual-${key}`].value, h.el[`prompt-${key}`].value, key);
  }
  assert.equal(restored.el["design-response-input"].value, raw);
  assert.equal(restored.el["design-edit-personality"].value, "보존할 AI 후보 성격 편집");
  assert.equal(restored.el["copy-design-request"].disabled, true);
  assert.equal(restored.el["apply-design-candidate"].disabled, true);
});

test("drafts without field modes restore all recommendations and keep existing editable AI results", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  const { response } = prepareDesign(h); parseDesign(h, response); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "이전 버전에서 작성한 외형");
  await h.flushDraft();
  const snap = store.data[DraftStore.STORAGE_KEY].snapshot;
  delete snap.design.fieldModes; delete snap.design.requestSeed.fieldModes;
  const raw = snap.design.responseText;
  const restored = setup({ draftStore: store.module }); await settle();
  for (const key of recommendationModeKeys) {
    assert.equal(restored.el[`design-mode-${key}-recommend`].getAttribute("aria-pressed"), "true", key);
  }
  assert.equal(restored.el["design-response-input"].value, raw);
  assert.equal(restored.el["design-edit-appearance"].value, "이전 버전에서 작성한 외형");
  assert.equal(restored.el["apply-design-candidate"].disabled, false);
});

test("manual target can be applied repeatedly and restored without AI rewrite or extra traits leaking into image prompts", async () => {
  const store = workingDraftStore();
  const service = fakeDesignService(async () => { throw new Error("Manual target must not request a recommendation"); },
    async () => { throw new Error("Manual target must not request a rewrite"); });
  const h = setup({ draftStore: store.module, designService: service }); await settle();
  h.importContext(importedContext());
  const target = "  이름: 민서\n역할·직업: 항구 기록관\n성격·말투: 침착하며 약속을 지킨다\n능력·특기: 필사와 분류  ";
  h.fire("design-mode-target-manual", "click");
  h.fire("design-manual-target", "input", target);
  const response = commonDesign();
  response.candidates[0].personality = "AI외부결과의무단성격";
  response.candidates[0].ability = "AI외부결과의무단초능력";
  const raw = JSON.stringify(response);
  parseDesign(h, response); chooseDesign(h);
  for (let index = 0; index < 2; index++) {
    assert.equal(h.el["apply-design-candidate"].disabled, false, h.el["design-editor-status"].textContent);
    assert.doesNotMatch(h.el["apply-design-candidate"].textContent, /재작성/);
    h.fire("apply-design-candidate", "click"); await settle();
    assert.equal(h.el["prompt-target"].value, target);
    assert.equal(h.el["design-manual-target"].value, target);
    for (const key of ["personality", "ability"]) {
      assert.equal(h.el[`design-edit-${key}`].disabled, true);
      assert.equal(h.el[`design-edit-${key}`].value, "");
      assert.equal(h.el[`design-edit-${key}`].getAttribute("aria-invalid"), "false");
      assert.equal(h.el[`recommendation-${key}`].value, "");
    }
  }
  await h.flushDraft();
  const restored = setup({ draftStore: store.module, designService: service }); await settle();
  assert.equal(restored.el["design-response-input"].value, raw);
  assert.equal(restored.el["prompt-target"].value, target);
  assert.equal(restored.el["design-mode-target-manual"].getAttribute("aria-pressed"), "true");
  assert.equal(restored.el["apply-design-candidate"].disabled, false, restored.el["design-editor-status"].textContent);
  for (const key of ["personality", "ability"]) {
    assert.equal(restored.el[`design-edit-${key}`].disabled, true);
    assert.equal(restored.el[`design-edit-${key}`].value, "");
  }
  restored.fire("apply-design-candidate", "click"); await settle();
  assert.equal(restored.el["prompt-target"].value, target);
  restored.fire("local-prompt-form", "submit");
  const prompt = restored.el["local-prompt-output"].value;
  assert.ok(prompt, restored.el["local-prompt-status"].textContent);
  assert.ok(prompt.includes("필사와 분류"));
  assert.ok(prompt.includes("침착하며 약속을 지킨다"));
  assert.ok(!prompt.includes(response.candidates[0].personality));
  assert.ok(!prompt.includes(response.candidates[0].ability));
  assert.equal(service.calls.length, 0);
  assert.equal(service.revisionCalls.length, 0);
  assert.equal(h.state.paidSubmissions, 0);
  assert.equal(restored.state.paidSubmissions, 0);
});

function nextRecommendationPayload(h) {
  h.fire("build-design-request", "click");
  assert.equal(h.el["copy-design-request"].disabled, false, h.el["design-status"].textContent);
  return JSON.parse(h.el["design-request-output"].value.split("--- 참고 자료와 원하는 특성 JSON ---")[1].split("--- 응답 JSON 형식 ---")[0]);
}

test("subsequent recommendations contain original user constraints and current traits without prior AI fields", async () => {
  const store = workingDraftStore(), service = fakeDesignService(async value => apiResult(value));
  const h = setup({ draftStore: store.module, designService: service }); await settle();
  h.importContext(importedContext());
  h.fire("prompt-target", "input", "어느 문파에도 소속되지 않은 성인");
  h.fire("design-mode-constraints-manual", "click");
  h.fire("design-manual-constraints", "input", "특수 비급 제외");
  h.fire("trait-gender-female", "click");
  const original = nextRecommendationPayload(h);
  assert.ok(!original.priorSuggestions);
  h.fire("recommend-design-api", "click"); await settle();
  chooseDesign(h); h.fire("apply-design-candidate", "click");
  chooseDesign(h, "candidate-2"); h.fire("apply-design-candidate", "click");
  const visible = currentDesignFields(h);
  assert.match(visible.target, /하린 2/);
  assert.equal(visible.constraints, "특수 비급 제외");
  h.fire("trait-gender-male", "click");
  const next = nextRecommendationPayload(h);
  assert.match(next.desired.target, /어느 문파에도 소속되지 않은 성인/);
  assert.match(next.desired.target, /성별: 남성/);
  assert.doesNotMatch(next.desired.target, /하린|여성/);
  assert.equal(next.desired.constraints, "특수 비급 제외");
  assert.ok(!Object.hasOwn(next, "priorSuggestions"));
  assert.doesNotMatch(JSON.stringify(next), /하린|남색 코트|위조 문서/);
  assert.deepEqual(currentDesignFields(h), visible);
  await h.flushDraft();
  const restored = setup({ draftStore: store.module, designService: service }); await settle();
  assert.equal(restored.el["design-request-output"].value, h.el["design-request-output"].value);
  assert.deepEqual(nextRecommendationPayload(restored), next);
  restored.fire("recommend-design-api", "click"); await settle();
  const api = service.calls.at(-1);
  assert.equal(api.fields.target, next.desired.target);
  assert.ok(!Object.hasOwn(api, "priorSuggestions"));
  assert.doesNotMatch(JSON.stringify(api.fields), /하린|남색 코트/);
  assert.equal(restored.el["design-results"].hidden, false, restored.el["design-api-status"].textContent);
  assert.deepEqual(currentDesignFields(restored), visible);
});

test("manual edits supersede suggestions, and a different story cannot inherit prior AI text", () => {
  const h = setup();
  h.importContext(importedContext());
  h.fire("prompt-target", "input", "직접 적은 나이 28세");
  parseDesign(h, commonDesign()); chooseDesign(h);
  h.fire("design-edit-appearance", "input", "내가 편집한 남색 코트");
  h.fire("apply-design-candidate", "click");
  const first = nextRecommendationPayload(h);
  assert.equal(first.desired.appearance, "내가 편집한 남색 코트");
  assert.ok(!Object.hasOwn(first, "priorSuggestions"));
  assert.equal(first.desired.target, "직접 적은 나이 28세");
  const applied = h.el["prompt-target"].value;
  h.fire("prompt-episode", "input", "전혀 다른 세계에서 시작한다.");
  const different = nextRecommendationPayload(h);
  assert.equal(different.desired.target, first.desired.target);
  assert.ok(!different.priorSuggestions);
  assert.equal(h.el["prompt-target"].value, applied);
  h.fire("prompt-episode", "input", importedContext().fields.episode);
  h.fire("design-mode-target-manual", "click");
  const locked = nextRecommendationPayload(h);
  assert.equal(locked.desired.target, applied);
  assert.equal(locked.priorSuggestions?.target, undefined);
  h.fire("design-mode-target-recommend", "click");
  h.fire("prompt-target", "input", "사용자가 다시 편집한 설정");
  const edited = nextRecommendationPayload(h);
  assert.equal(edited.desired.target, "사용자가 다시 편집한 설정");
  assert.equal(edited.priorSuggestions?.target, undefined);
  h.fire("prompt-target", "input", applied);
  assert.equal(nextRecommendationPayload(h).desired.target, applied, "deliberately retyped text stays direct");
});

const oldWork = () => importedContext({
  fields: { episode: "무림의 휴전이 만료되었다.", concept: "화경 완숙", character: "모용휘", worldbook: "무림맹",
    recommendedProfile: "[추천 대화 프로필 1]\n별호: 공명자\n무공: 무극멸신공" }
});
const campusWork = () => importedContext({
  fields: { episode: "게임 채팅에서 서하짱과 처음 만났다.", concept: "대학 로맨스", character: "박서하", worldbook: "",
    recommendedProfile: "[추천 대화 프로필 1]\n나이: 21세\n설명: 게임에서 만난 사람" },
  sources: [{ label: "현재 프로필", url: "https://zeta-ai.io/ko/plots/campus-story/profile" }]
});
const previousWords = /무림|모용휘|한도겸|화경|무소속|현대 의상 제외|검은 도포|옛 추천|공명자|탄탄한 체형|priorSuggestions/;
test("old work and its manual conditions are separated from clipboard, Gemini, image, profile and persisted active draft", async () => {
  const store = workingDraftStore(), service = fakeDesignService(async value => apiResult(value));
  const h = setup({ draftStore: store.module, designService: service, profile: true }); await settle();
  h.importContext(oldWork());
  h.fire("design-mode-target-manual", "click");
  h.fire("design-manual-target", "input", "이름: 한도겸\n신분: 무소속");
  h.fire("prompt-appearance", "input", "검은 도포");
  h.fire("prompt-constraints", "input", "현대 의상 제외");
  h.fire("trait-build-athletic", "click");
  h.fire("build-design-request", "click");
  const result = commonDesign(); result.candidates[0].title = "옛 추천";
  parseDesign(h, result); chooseDesign(h); h.fire("apply-design-candidate", "click");
  h.fire("profile-prepare", "click"); await settle();
  h.fire("image-prompt", "input", "한도겸의 검은 도포");
  assert.equal(h.importContext(campusWork()), false);
  assert.equal(h.el["recommend-design-api"].disabled, true);
  h.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 0);
  h.fire("keep-current-context", "click");
  assert.match(h.el["prompt-target"].value, /한도겸/);
  h.importContext(campusWork()); h.fire("apply-imported-context", "click");
  assert.equal(h.el["design-mode-target-recommend"].getAttribute("aria-pressed"), "true");
  assert.equal(h.el["trait-build-unset"].getAttribute("aria-pressed"), "true");
  assert.equal(h.el["profile-preview"].hidden, true);
  assert.equal(h.el["design-results"].hidden, true); assert.equal(h.el["design-candidates"].children.length, 0);
  for (const id of ["image-prompt", "profile-draft-name", "profile-draft-description", "design-request-output",
    "design-response-input", "design-edit-ability", "design-revision-request"]) assert.equal(h.el[id].value, "", id);
  assert.equal(h.state.imageImports.at(-1).options.newPlot, true);
  const next = nextRecommendationPayload(h);
  assert.deepEqual(next.desired, { target: "", appearance: "", scene: "", constraints: "" });
  h.fire("copy-design-request", "click"); await settle();
  assert.match(h.state.copied.at(-1), /박서하/);
  assert.doesNotMatch(h.state.copied.at(-1), previousWords);
  await h.flushDraft();
  assert.doesNotMatch(JSON.stringify(store.data[DraftStore.STORAGE_KEY]), previousWords);
  assert.match(store.data[DraftStore.PREVIOUS_KEY].snapshot.fields.target, /한도겸/);
  const nextTab = setup({ draftStore: store.module, designService: service }); await settle();
  nextTab.fire("design-mode-constraints-manual", "click");
  nextTab.fire("design-manual-constraints", "input", "학생증 유지");
  nextTab.fire("recommend-design-api", "click"); await settle();
  assert.equal(service.calls.length, 1);
  assert.equal(service.calls[0].fields.constraints, "학생증 유지");
  assert.doesNotMatch(JSON.stringify(service.calls[0]), previousWords);
  nextTab.fire("restore-previous-work", "click");
  assert.match(nextTab.el["prompt-target"].value, /한도겸/);
  assert.match(nextTab.el["prompt-episode"].value, /무림/);
  assert.match(nextTab.el["design-response-input"].value, /옛 추천/);
  nextTab.fire("restore-previous-work", "click");
  assert.equal(nextTab.el["prompt-constraints"].value, "학생증 유지");
  assert.match(nextTab.el["prompt-episode"].value, /서하짱/);
});

test("first upgrade quarantines an already mixed legacy draft, with one recoverable copy", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  h.importContext(campusWork()); h.fire("prompt-target", "input", "이름: 한도겸\n신분: 무소속");
  h.fire("prompt-constraints", "input", "현대 의상 제외"); h.fire("trait-build-athletic", "click");
  h.fire("build-design-request", "click"); await h.flushDraft();
  const legacy = store.data[DraftStore.STORAGE_KEY].snapshot;
  delete legacy.design.workScoped;
  legacy.design.requestSeed.priorSuggestions = { scene: "검은 도포" };
  const next = setup({ draftStore: store.module }); await settle();
  const payload = nextRecommendationPayload(next);
  assert.doesNotMatch(JSON.stringify(payload), previousWords);
  assert.match(JSON.stringify(payload), /서하짱/);
  next.fire("prompt-target", "input", "직접 입력한 현재 작품의 대학생");
  await next.flushDraft();
  const reopened = setup({ draftStore: store.module }); await settle();
  assert.equal(nextRecommendationPayload(reopened).desired.target, "직접 입력한 현재 작품의 대학생");
  reopened.fire("restore-previous-work", "click");
  assert.match(reopened.el["prompt-target"].value, /한도겸/);
  reopened.fire("start-current-work", "click");
  assert.doesNotMatch(JSON.stringify(nextRecommendationPayload(reopened)), previousWords);
});

test("different episodes with no plot links clear inherited inputs and late Gemini responses", async () => {
  const pending = deferred(), service = fakeDesignService(() => pending.promise);
  const h = setup({ designService: service });
  h.importContext({ ...oldWork(), sources: [] });
  h.fire("prompt-target", "input", "한도겸"); h.fire("recommend-design-api", "click"); await settle();
  h.importContext({ ...campusWork(), sources: [] });
  h.fire("apply-imported-context", "click");
  assert.equal(service.calls[0].signal.aborted, true);
  pending.resolve(apiResult(service.calls[0])); await settle();
  assert.equal(h.el["design-response-input"].value, "");
  assert.doesNotMatch(JSON.stringify(nextRecommendationPayload(h)), previousWords);
});

test("draft origin metadata is validated and older drafts treat unmarked character text as direct", async () => {
  const store = workingDraftStore(), h = setup({ draftStore: store.module }); await settle();
  h.importContext(importedContext()); parseDesign(h, commonDesign()); chooseDesign(h); h.fire("apply-design-candidate", "click");
  await h.flushDraft();
  const snapshot = store.data[DraftStore.STORAGE_KEY].snapshot;
  assert.equal(snapshot.design.aiOrigins.target.applied, snapshot.fields.target);
  for (const invalid of [[], null, { apiKey: "not allowed" }, { target: { original: "old", applied: 1 } },
    { target: { original: "old", applied: "new", unexpected: "extra" } }]) {
    assert.throws(() => DraftStore.normalize({ ...snapshot, design: { ...snapshot.design, aiOrigins: invalid } }));
  }
  delete snapshot.design.aiOrigins;
  const legacy = setup({ draftStore: store.module }); await settle();
  const request = nextRecommendationPayload(legacy);
  assert.equal(request.desired.target, snapshot.fields.target);
  assert.ok(!request.priorSuggestions);
});
