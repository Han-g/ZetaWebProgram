"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../extension/src/character-prompt-core.js");
const Recommendation = require("../extension/src/character-recommendation-core.js");
const html = fs.readFileSync(path.join(__dirname, "../extension/options.html"), "utf8");
const script = fs.readFileSync(path.join(__dirname, "../extension/src/character-prompt-ui.js"), "utf8");
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); };

class Element {
  constructor(id) {
    this.id = id; this.value = ""; this.textContent = ""; this.disabled = false; this.hidden = false;
    this.listeners = {}; this.attributes = {}; this.classes = new Set(); this.children = [];
    this.classList = { toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name) };
  }
  addEventListener(type, callback) { (this.listeners[type] ??= []).push(callback); }
  dispatchEvent(event) { for (const callback of this.listeners[event.type] || []) callback(event); return true; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  replaceChildren(...children) { this.children = children; }
  focus() { this.focused = true; }
  select() { this.selected = true; }
  set innerHTML(_) { throw new Error("User input must never be interpreted as HTML"); }
}

function setup({ clipboardFailure = false, core = Core, recommendation = Recommendation } = {}) {
  const el = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element(id)]));
  for (const [, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)) el[id].hidden = true;
  for (const [, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bdisabled\b[^>]*>/g)) el[id].disabled = true;
  el["image-prompt"].disabled = false; // Normal tests model options.js after its settings load.
  el["workflow-mode"].value = "image";
  const state = { copied: [], paidSubmissions: 0, inputEvents: 0, imageImports: [] };
  el["generation-form"].addEventListener("submit", () => { state.paidSubmissions++; });
  el["image-prompt"].addEventListener("input", () => { state.inputEvents++; });
  const context = {
    ZetaCharacterPromptCore: core,
    ZetaCharacterRecommendationCore: recommendation,
    ZetaImageReferenceUI: { importProfileImages: (images, selectedUrl) => state.imageImports.push({ images, selectedUrl }) },
    document: { getElementById: id => el[id], createElement: tag => new Element(tag) },
    URL,
    navigator: { clipboard: { async writeText(text) {
      if (clipboardFailure) throw new Error("Clipboard not permitted");
      state.copied.push(text);
    } } },
    Event: class Event { constructor(type, options = {}) { this.type = type; Object.assign(this, options); } },
    fetch() { throw new Error("Local mode must never call an API"); }
    // No chrome, session keys, permissions or storage exist in this context.
  };
  vm.runInNewContext(script, context, { filename: "character-prompt-ui.js" });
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
  return { el, state, fire, build, importContext: value => context.ZetaCharacterPromptUI.importContext(value) };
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

test("applying a prompt updates the image input and mode without submitting a paid request", () => {
  const { el, state, fire, build } = setup();
  build();
  fire("apply-local-prompt", "click");
  assert.equal(el["image-prompt"].value, el["local-prompt-output"].value);
  assert.equal(el["workflow-mode"].value, "image");
  assert.equal(el["image-workflow"].hidden, false);
  assert.equal(el["prompt-workflow"].hidden, true);
  assert.equal(state.inputEvents, 1);
  assert.equal(state.paidSubmissions, 0);
  assert.match(el["workflow-status"].textContent, /생성 버튼을 별도로/);
});

test("existing image text is preserved until an explicitly labeled replacement action", () => {
  const { el, fire, build } = setup();
  fire("image-prompt", "input", "이미 작성한 요청문");
  build();
  assert.equal(el["image-prompt"].value, "이미 작성한 요청문");
  assert.equal(el["apply-local-prompt"].textContent, "기존 이미지 요청문을 교체해 적용");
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

test("oversized pasted input stays intact and is rejected without silently truncating it", () => {
  const { el, fire, build } = setup();
  const input = "설".repeat(6001);
  build(input);
  assert.equal(el["prompt-concept"].value, input);
  assert.match(el["local-prompt-status"].textContent, /6,000자 이내/);
  assert.match(el["prompt-concept-count"].textContent, /6,001.*한도 초과/);
  assert.equal(el["local-prompt-result"].hidden, true);
  assert.equal(el["apply-local-prompt"].disabled, true);
  const conceptTag = html.match(/<textarea\b[^>]*id="prompt-concept"[^>]*>/)[0];
  assert.equal(conceptTag.includes("maxlength"), false);
  fire("prompt-concept", "input", "");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-status"].textContent, /하나 이상/);
});

test("active image requests keep their cancel control visible by blocking workflow switches", () => {
  const { el, fire } = setup();
  el["generation-form"].attributes["aria-busy"] = "true";
  el["cancel-request"].disabled = false;
  fire("workflow-mode", "change", "prompt");
  assert.equal(el["workflow-mode"].value, "image");
  assert.equal(el["image-workflow"].hidden, false);
  assert.equal(el["prompt-workflow"].hidden, true);
  assert.match(el["workflow-status"].textContent, /완료하거나 취소/);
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
  return { fields: { concept: "불러온 도시", worldbook: "기계 없는 세계", character: "기존 상대: 은빛 눈" },
    sources: [{ label: "캐릭터 프로필", url: "https://zeta-ai.io/ko/plots/12345678-1234-4123-8123-123456789abc/profile" }],
    warnings: ["읽은 시점의 공개 설정입니다."], createdAt: 1796490000000, ...overrides };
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
  assert.match(el["local-prompt-status"].textContent, /6,000자/);
  assert.equal(el["local-prompt-result"].hidden, true);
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

test("newly imported sources invalidate recommendations and old links while preserving user edits", () => {
  const { el, fire, importContext } = setup();
  importContext(importedContext());
  fire("prompt-target", "input", "성인 기록관");
  fire("local-prompt-form", "submit");
  fire("recommendation-appearance", "input", "검증용 새 의상");
  const nextUrl = "https://zeta-ai.io/ko/plots/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/profile?fromRoom=true#top";
  importContext(importedContext({ sources: [{ label: "다른 공개 프로필", url: nextUrl }] }));
  fire("apply-imported-context", "click");
  assert.equal(el["local-prompt-result"].hidden, true);
  assert.equal(el["recommendation-appearance"].value, "검증용 새 의상");
  assert.equal(el["recommendation-stale"].hidden, false);
  fire("keep-recommendation", "click");
  fire("local-prompt-form", "submit");
  assert.match(el["local-prompt-output"].value, /aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\/profile/);
  assert.doesNotMatch(el["local-prompt-output"].value, /12345678-1234|fromRoom|#top/);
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
