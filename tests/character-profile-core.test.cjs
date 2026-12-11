"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/character-profile-core.js");
const Prompt = require("../extension/src/character-prompt-core.js");

test("profile mapping extracts name and character content while excluding image-only sections", () => {
  const fields = { target: "이름: 서린\r\n나이·성별: 성인 여성\r\n성격·말투: 차분함\r\n목표·배경: ",
    appearance: "머리·눈: 검은 머리와 은빛 눈\n체형·인상: \n의상·색상: 파란 코트",
    scene: "장소·배경: 항구\n표정·자세: 미소 🦊", constraints: "유지할 설정: 비행 능력 없음\n제외할 요소: " };
  const before = structuredClone(fields), result = Core.fromFields(fields);
  assert.equal(result.name, "서린");
  assert.equal(result.description, "[역할·성격·관계]\n나이·성별: 성인 여성\r\n성격·말투: 차분함\n\n[외형·특성]\n머리·눈: 검은 머리와 은빛 눈\n의상·색상: 파란 코트");
  assert.deepEqual(fields, before);
  assert.ok(!result.description.includes("이름:"));
  assert.ok(!result.description.includes("목표·배경:"));
  assert.ok(!result.description.includes("항구"));
  assert.ok(!result.description.includes("비행 능력 없음"));
});

test("image-only text does not consume profile input or description limits and stays unchanged", () => {
  const fields = { target: "이름: 서린\n역할: 기록관", appearance: "파란 코트",
    scene: "장면".repeat(25000), constraints: "조건".repeat(25000) };
  const before = structuredClone(fields);
  const preview = Core.fromFields(fields);
  assert.deepEqual(preview, Core.fromFields({ target: fields.target, appearance: fields.appearance }));
  assert.doesNotThrow(() => Core.normalizeDraft(preview));
  assert.deepEqual(fields, before);
  assert.throws(() => Core.fromFields({ scene: "항구 장면", constraints: "빨간색 제외" }), /먼저 입력/);
  for (const invalid of [{ target: "기록관", scene: {} }, { target: "기록관", constraints: 42 }]) {
    assert.throws(() => Core.fromFields(invalid), /글자로 입력/);
  }
});

test("legacy preview migration removes only generated image sections and preserves other edited sections", () => {
  const before = "  [직접 쓴 메모 아님]\r\n보존할 첫 문장  \r\n\r\n[역할·성격·관계]\r\n수정한 성격\r\n\r\n"
    + "[장면·구도]\r\n삭제할 장면\r\n\r\n[외형·특성]\r\n사용자 편집 코트  \r\n\r\n"
    + "[유지 조건]\r\n삭제할 이미지 조건\r\n\r\n[직접 추가한 배경]\r\n수정한 과거\r\n";
  const expected = "  [직접 쓴 메모 아님]\r\n보존할 첫 문장  \r\n\r\n[역할·성격·관계]\r\n수정한 성격\r\n\r\n"
    + "[외형·특성]\r\n사용자 편집 코트  \r\n\r\n[직접 추가한 배경]\r\n수정한 과거\r\n";
  assert.equal(Core.stripImageOnlySections(before), expected);
  assert.equal(Core.stripImageOnlySections(expected), expected);
  assert.equal(Core.stripImageOnlySections("[장면·구도]\n항구\n\n[유지 조건]\n제외 조건"), "");
  const plain = "  서술 속 [장면·구도]는 유지\n[유지 조건]이라는 단어\n [장면·구도]\n직접 쓴 형식  ";
  assert.equal(Core.stripImageOnlySections(plain), plain);
  assert.throws(() => Core.stripImageOnlySections({}), /글자로 입력/);
});

test("name-only drafts leave description empty and duplicate equal names are harmless", () => {
  assert.deepEqual(Core.fromFields({ target: "이름: 연우\n이름: 연우" }), { name: "연우", description: "" });
  assert.throws(() => Core.fromFields({ target: "이름: 연우\n이름: 소라" }), /서로 다른 이름/);
  const plain = Core.fromFields({ target: "다른 이름: 소라\n별명을 가진 기록관" });
  assert.equal(plain.name, "");
  assert.ok(plain.description.includes("다른 이름: 소라"));
});

test("blank templates cannot become profile content", () => {
  assert.throws(() => Core.fromFields({ ...Prompt.CHARACTER_TEMPLATES }), /빈 작성 양식/);
  assert.throws(() => Core.fromFields({}), /먼저 입력/);
  assert.throws(() => Core.fromFields({ target: "이름: \n나이·성별: " }), /먼저 입력/);
});

test("reference material and unknown fields cannot leak into profile mapping", () => {
  for (const fields of [{ concept: "world", target: "인물" }, { recommendation: "AI 추천", target: "인물" },
    { target: 1 }, null, [], "target"]) assert.throws(() => Core.fromFields(fields));
  assert.throws(() => Core.fromFields({ target: "가".repeat(40001) }), /40,000/);
});

test("long previews remain complete and only applying rejects the description limit", () => {
  const text = "설정".repeat(650);
  const preview = Core.fromFields({ target: text });
  assert.equal(preview.description, `[역할·성격·관계]\n${text}`);
  assert.throws(() => Core.normalizeDraft(preview), /1,000자 이내/);
  assert.deepEqual(Core.normalizeDraft({ name: "", description: "가".repeat(1000) }), { name: "", description: "가".repeat(1000) });
});

test("blank fields mean preserve existing values, while empty drafts and invalid names are rejected", () => {
  assert.deepEqual(Core.normalizeDraft({ name: "  연우  ", description: "  " }), { name: "연우", description: "" });
  assert.deepEqual(Core.normalizeDraft({ name: "", description: "첫 줄\n둘째 줄" }), { name: "", description: "첫 줄\n둘째 줄" });
  assert.throws(() => Core.normalizeDraft({ name: "", description: "" }), /빈 칸은 기존 입력/);
  assert.throws(() => Core.normalizeDraft({ name: "가".repeat(101), description: "" }), /100자 이내/);
  for (const draft of [{ name: "첫\n둘", description: "" }, { name: "", description: "a\u0000b" },
    { name: "이름", description: "설명", extra: true }, { name: "이름" }, null]) assert.throws(() => Core.normalizeDraft(draft));
});
