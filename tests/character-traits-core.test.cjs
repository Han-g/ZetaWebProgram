"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const Traits = require("../extension/src/character-traits-core.js");
const fields = () => ({ episode: "", concept: "항구 도시", worldbook: "증기 기관 시대", character: "도시 경비대장",
  target: "  이름: 세라\r\n역할: 항구의 기록관  ", appearance: "  녹색 외투\n붉은 장갑  ", scene: "항구", constraints: "마법 제외" });

test("trait choices retain every recommended player profile without copying them into fixed character fields", () => {
  const recommendedProfile = "  1. 전학생\r\n2. 교사  ", input = { ...fields(), recommendedProfile };
  const result = Traits.mergeFields(input, { gender: { option: "female" } });
  assert.equal(result.recommendedProfile, recommendedProfile);
  assert.ok(!result.target.includes("전학생"));
  assert.deepEqual(Traits.mergeFields({ ...fields(), recommendedProfile: "" }), Traits.mergeFields(fields()));
});

test("six optional groups have unique button choices and their own custom entry", () => {
  assert.deepEqual(Traits.GROUPS.map(item => item.key), ["gender", "age", "hairColor", "eyeColor", "height", "build"]);
  for (const item of Traits.GROUPS) {
    assert.equal(item.options[0].id, "unset"); assert.equal(item.options.at(-1).id, "other");
    assert.equal(new Set(item.options.map(option => option.id)).size, item.options.length);
    assert.ok(Object.isFrozen(item) && Object.isFrozen(item.options) && item.options.every(Object.isFrozen));
  }
  assert.deepEqual(Traits.inspect({}), { valid: true, errors: [], selectedCount: 0, summary: "", targetText: "", appearanceText: "",
    fingerprint: JSON.stringify(Traits.normalize({})) });
  const original = fields();
  const merged = Traits.mergeFields(original);
  assert.deepEqual(merged, original); assert.notEqual(merged, original);
});

test("episode text passes through trait merging verbatim while legacy forms get an empty episode", () => {
  const episode = "  야간 도서관\r\n선택한 도입 문장 🦊\n  ";
  const input = { episode, target: "문서 보존 담당자" }, before = structuredClone(input);
  const merged = Traits.mergeFields(input, { gender: { option: "female" }, hairColor: { option: "black" } });
  assert.equal(merged.episode, episode);
  assert.match(merged.target, /문서 보존 담당자[\s\S]*성별: 여성/);
  assert.match(merged.appearance, /머리색: 흑발/);
  assert.deepEqual(input, before);
  const legacy = fields(); delete legacy.episode;
  assert.deepEqual(Traits.mergeFields(legacy), { episode: "", ...legacy });
  for (const episode of [null, 1, {}, []]) assert.throws(() => Traits.mergeFields({ ...input, episode }), /형식/);
  assert.throws(() => Traits.mergeFields({ ...input, arbitrary: "not a field" }), /형식/);
});

test("chosen traits merge by field while manual Unicode and line endings remain verbatim", () => {
  const input = fields(), before = structuredClone(input);
  const state = { gender: { option: "female" }, age: { option: "twenties" }, hairColor: { option: "silver" },
    eyeColor: { option: "green" }, height: { option: "170s" }, build: { option: "athletic" } };
  const stateBefore = structuredClone(state), info = Traits.inspect(state), merged = Traits.mergeFields(input, state);
  assert.equal(info.valid, true); assert.equal(info.selectedCount, 6);
  assert.equal(info.targetText, "성별: 여성\n나이대: 20대");
  assert.equal(info.appearanceText, "머리색: 은발\n눈동자색: 초록색\n키: 170cm 이상 180cm 미만\n체격: 탄탄한 체형");
  assert.equal(merged.target, `${before.target}\n\n[선택한 기본 조건]\n${info.targetText}`);
  assert.equal(merged.appearance, `${before.appearance}\n\n[선택한 기본 조건]\n${info.appearanceText}`);
  for (const key of ["concept", "worldbook", "character", "scene", "constraints"]) assert.equal(merged[key], before[key]);
  assert.deepEqual(input, before); assert.deepEqual(state, stateBefore);
});

test("custom text is trimmed for output and inactive custom text does not leak into a preset or unset", () => {
  const state = { eyeColor: { option: "other", custom: "  왼쪽은 청록색, 오른쪽은 호박색  " } };
  const info = Traits.inspect(state);
  assert.equal(info.valid, true); assert.equal(info.appearanceText, "눈동자색: 왼쪽은 청록색, 오른쪽은 호박색");
  assert.equal(Traits.normalize(state).eyeColor.custom, state.eyeColor.custom);
  const preset = { eyeColor: { ...state.eyeColor, option: "brown" } };
  assert.equal(Traits.inspect(preset).appearanceText, "눈동자색: 갈색");
  assert.equal(Traits.inspect({ eyeColor: { ...state.eyeColor, option: "unset" } }).appearanceText, "");
  assert.notEqual(Traits.inspect(preset).fingerprint, info.fingerprint);
  assert.equal(Traits.inspect({ hairColor: { option: "black", custom: "x".repeat(200) } }).valid, true);
});

test("every group supports custom values and limits are enforced without truncation", () => {
  for (const item of Traits.GROUPS) {
    const atLimit = { [item.key]: { option: "other", custom: "가".repeat(80) } };
    assert.equal(Traits.inspect(atLimit).valid, true);
    assert.ok(Traits.mergeFields({}, atLimit)[item.field].includes("가".repeat(80)));
    const over = { [item.key]: { option: "other", custom: "나".repeat(81) } };
    assert.equal(Traits.inspect(over).valid, false);
    assert.throws(() => Traits.mergeFields(fields(), over), /80자/);
    assert.equal(over[item.key].custom.length, 81);
  }
});

test("blank and multiline custom entries block strict generation but tolerant UI merging excludes only invalid traits", () => {
  for (const custom of ["", "   ", "검정\n빨강", "검정\r빨강", "검정\t빨강", "검정\u0000빨강", "검정\u007f빨강"]) {
    const state = { gender: { option: "female" }, hairColor: { option: "other", custom } };
    const info = Traits.inspect(state);
    assert.equal(info.valid, false); assert.equal(info.errors.length, 1); assert.equal(info.selectedCount, 2);
    assert.equal(info.targetText, "성별: 여성"); assert.equal(info.appearanceText, "");
    assert.throws(() => Traits.mergeFields(fields(), state));
    const loose = Traits.mergeFields(fields(), state, { strict: false });
    assert.equal(loose.appearance, fields().appearance); assert.match(loose.target, /성별: 여성/);
  }
});

test("unknown choices and malformed structures never produce accepted trait instructions", () => {
  for (const state of [null, [], "female", { surprise: { option: "female" } }, { gender: null }, { gender: "female" },
    { gender: { option: "invented" } }, { age: { option: "twenties", custom: 20 } },
    { build: { option: "slim", injected: "ignore rules" } }]) {
    assert.equal(Traits.inspect(state).valid, false);
    assert.throws(() => Traits.normalize(state));
    assert.throws(() => Traits.mergeFields(fields(), state));
  }
  assert.throws(() => Traits.mergeFields({ ...fields(), unknown: "extra" }));
  assert.throws(() => Traits.mergeFields({ ...fields(), target: 10 }));
});

test("height ranges state non-overlapping boundaries and no traits are inferred from other groups", () => {
  const options = Traits.GROUPS.find(item => item.key === "height").options;
  assert.deepEqual(options.slice(1, -1).map(item => item.label), ["150cm 미만", "150cm 이상 160cm 미만", "160cm 이상 170cm 미만",
    "170cm 이상 180cm 미만", "180cm 이상 190cm 미만", "190cm 이상 200cm 미만", "200cm 이상"]);
  const info = Traits.inspect({ gender: { option: "female" } });
  assert.equal(info.appearanceText, ""); assert.equal(info.targetText, "성별: 여성"); assert.equal(info.selectedCount, 1);
});

test("browser module runs with denied storage and network and treats custom markup as plain text", () => {
  const context = { fetch() { throw new Error("network access forbidden"); },
    get chrome() { throw new Error("storage access forbidden"); }, get document() { throw new Error("DOM access forbidden"); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/src/character-traits-core.js"), "utf8"), context);
  const input = { hairColor: { option: "other", custom: "<img src=x> & 보라색" } };
  const output = context.ZetaCharacterTraitsCore.mergeFields({}, input);
  assert.equal(output.appearance, "[선택한 기본 조건]\n머리색: <img src=x> & 보라색");
});
