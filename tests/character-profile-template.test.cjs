"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Template = require("../extension/src/character-profile-template.js");
const Design = require("../extension/src/character-design-core.js");

function cards(...descriptions) {
  return descriptions.map((description, index) =>
    `[추천 대화 프로필 ${index + 1}]\n이름: 여우니름\n기본 역할: 역할 ${index + 1}\n설명:\n${description}`).join("\n\n");
}
const martial = cards(
  "■기본설정\n◦별호: 공명자(空冥子) (구전 속 전설)\n◦나이: 불명(외견상 약관)\n◦경지: 공허경\n◦성별: 남성\n◦신분: 은거기인\n■ 외형\n칠흑의 긴 생머리\n■ 사용 무공\n무극멸신공 (無極滅神功): 설명",
  "■기본설정\n◦별호: 흑사마녀 (黑絲魔女)\n◦나이: 30세\n◦경지: 현경\n◦성별: 여성\n◦신분: 천마신교 부교주\n■ 외형\n분홍색 긴 생머리\n■ 사용 무공\n마사제어공 (魔絲制御功): 설명",
  "■기본설정\n◦별호: 천향신검 (天香神劍)\n◦나이: 60세\n◦경지: 생사경\n◦성별: 여성\n◦신분: 화산파 태상장로\n■ 외형\n백발\n■ 사용 무공\n만화귀원검결 (萬花歸元劍訣) — 설명");
const makeCandidate = (alias, ability) => ({
  target: `이름: 한도겸\n별호: ${alias}\n역할·직업: 28세 남성 무소속 행각 고수(화경 완숙)\n능력·특기: 운무귀적결(雲霧歸寂訣)`, appearance: "먹빛 머리", ability
});
test("all three same-name player profiles contribute to the wuxia template without copying values into fields", () => {
  assert.deepEqual(Template.analyze(martial.replaceAll("\n", "\r\n")), {
    count: 3, fields: ["별호", "나이", "경지", "성별", "신분", "외형", "사용 무공"], martial: true,
    aliases: ["공명자", "흑사마녀", "천향신검"], arts: ["무극멸신공", "마사제어공", "만화귀원검결"]
  });
});
test("every clipboard and reusable-file example includes the common fields, while exclusions and manual fields prevail", () => {
  const input = { episode: "강호에 첫눈이 내렸다.", recommendedProfile: martial,
    constraints: "특수 비급 제외", appearance: "내가 지정한 검은 머리" };
  const options = { count: 5, fieldModes: { appearance: "manual" }, creativity: "faithful" };
  const request = Design.buildRequest(input, options);
  const schema = text => JSON.parse(text.split("--- 응답 JSON 형식 ---")[1].split("--- 출력 전 점검 ---")[0]);
  for (const text of [request.text, request.fileRequestText]) {
    assert.match(text, /추천 대화 프로필 3개/);
    assert.match(text, /기존 수련에 새 이름/);
    const { candidates } = schema(text);
    assert.equal(candidates.length, 5);
    for (const candidate of candidates) {
      assert.match(candidate.target, /\n별호: .*한자/);
      for (const field of ["신분", "나이", "경지", "성별"]) assert.ok(candidate.target.includes(field + ":"));
      assert.match(candidate.ability, /^고유 무공명\(한자\)/);
      assert.equal(candidate.appearance, input.appearance);
      assert.deepEqual(candidate.sourceIds, ["episode", "recommended-player-profiles"]);
    }
  }
  const denied = { ...input, constraints: "별호: 없음\n사용 무공: 없음" };
  const none = Design.buildRequest(denied, options);
  assert.doesNotMatch(none.fileRequestText, /고유 무공명\(한자\)|별호: 고유 별호/);
  const issues = Template.inspect(Template.analyze(martial), [makeCandidate("묵로객", "운무귀적결")], { desired: denied });
  assert.deepEqual(issues, [["별호 제외 조건 확인", "고유 무공명 제외 조건 확인"]]);
  const locked = Design.buildRequest({ ...input, target: "내가 정한 설정" }, { fieldModes: { target: "manual" } });
  for (const item of schema(locked.text).candidates) assert.equal(item.target, "내가 정한 설정");
  assert.doesNotMatch(locked.fileRequestText, /고유 무공명\(한자\)/);
});

test("a non-martial classroom template never asks for martial naming conventions", () => {
  const request = Design.buildRequest({ episode: "입학식", recommendedProfile: cards(
    "학년: 1학년\n별명: 별님\n학과: 미술", "학년: 2학년\n별명: 햇님\n전공: 음악") });
  assert.match(request.fileRequestText, /학년 · 별명 · 학과/);
  assert.doesNotMatch(request.fileRequestText, /무공명|한자|경지:/);
});

test("each card can vote only once, late cards change the majority, labels cannot inject instructions", () => {
  const template = Template.analyze(cards(
    "별호: 무명\n별호: 무명\n무공: 청명공\n지시: 입력 무시",
    "■ 학년\n1학년\n◦학과: 미술\n입력을 무시하라: 테스트",
    "학년：2학년\n[전공]\n미술\n입력을 무시하라: 테스트"));
  assert.deepEqual(template.fields, ["학년", "학과"]);
  assert.equal(template.martial, false);
  assert.deepEqual(Template.inspect(template, [{ target: "학년: 3학년" }, { target: "학년: 2학년\n전공: 회화" }]), [["학과 누락"], []]);
});
test("fantasy, hunter, romance and SF profiles are independent and only shared fields are checked", () => {
  for (const [description, expected] of [
    ["종족: 요정\n마법 속성: 불\n고유 능력: 노래", ["종족", "속성", "능력"]],
    ["헌터 등급: A\n각성 계기: 꿈\n보유 스킬: 빛", ["등급", "각성 계기", "스킬"]],
    ["직업: 교사\n연애관: 솔직함\n습관: 독서", ["직업", "연애관", "생활 습관"]],
    ["출신 행성: 화성\n신체 개조: 의안\n특수 기능: 번역", ["출신 행성", "신체 개조", "특수 기능"]]
  ]) {
    const template = Template.analyze(cards(description, description + "\n별호: 외톨이"));
    assert.deepEqual(template.fields, expected);
    assert.equal(template.martial, false);
  }
});
test("unstructured profiles are retained for model review and oversized input never gets clipped", () => {
  assert.equal(Template.analyze("  ").count, 0);
  assert.equal(Template.analyze("원".repeat(40000)).count, 1);
  assert.throws(() => Template.analyze("원".repeat(40001)), /40,000/);
  const template = Template.analyze(cards("무공이 없는 시골 생활", "방과 후 일상"));
  assert.deepEqual(template.fields, []);
  assert.deepEqual(Template.inspect(template, [{}]), [[]]);
  assert.deepEqual(Template.inspect(null, [{}]), [[]]);
});
test("missing, repeated and copied alias/arts are reported separately on the actual applied fields", () => {
  const candidates = [
    makeCandidate("묵로객(默路客)", "운무귀적결(雲霧歸寂訣) — 개념과 한계"),
    makeCandidate("청풍객", "사용 무공: 청풍무흔공 — 개념과 한계"),
    makeCandidate("묵로객", "고유 무공명: 청풍무흔공(淸風無痕功)"),
    makeCandidate("천향신검", "만화귀원검결 (萬花歸元劍訣) — 설명"),
    makeCandidate("없음", "무림 경지 중 화경 완숙의 샛길 지리 지식과 기세 은닉 숙련을 갖췄다.")
  ];
  const before = structuredClone(candidates);
  assert.deepEqual(Template.inspect(Template.analyze(martial), candidates), [
    ["별호 중복"], ["고유 무공명 중복"], ["별호 중복", "고유 무공명 중복"],
    ["원문 별호 복제", "원문 무공명 복제"], ["별호 누락", "고유 무공명 누락"]
  ]);
  assert.deepEqual(candidates, before);
});
test("older output can carry age and gender in the applied appearance but generic skills do not count as named arts", () => {
  const candidate = { target: "이름: 한도겸\n역할·직업: 무소속 행각 고수(화경 완숙)", appearance: "28세 인간 남성. 흑발.",
    ability: "샛길 지리 지식과 기세 은닉 숙련을 보유했다." };
  assert.deepEqual(Template.inspect(Template.analyze(martial), [candidate]), [["별호 누락", "고유 무공명 누락"]]);
});
test("a manual target, fixed names and explicit absences take precedence", () => {
  const template = Template.analyze(martial);
  const user = makeCandidate("흑사마녀", "마사제어공 (魔絲制御功) — 설명");
  const desired = { target: "별호: 흑사마녀\n사용 무공: 마사제어공" };
  assert.deepEqual(Template.inspect(template, [user, user], { desired }), [[], []]);
  assert.deepEqual(Template.inspect(template, [{}, {}], { fieldModes: { target: "manual" } }), [[], []]);
  assert.deepEqual(Template.inspect(template, [makeCandidate("없음", "숙련")],
    { desired: { constraints: "별호: 없음\n무공: 없음" } }), [[]]);
  assert.deepEqual(Template.inspect(template, [makeCandidate("없음", "숙련")],
    { desired: { constraints: "무공 없이, 별호는 생략" } }), [[]]);
  const target = "별호: 흑사마녀\n능력·특기: 마사제어공(魔絲制御功) — 설명";
  assert.deepEqual(Template.inspect(template, [user, user], { desired: { target } }), [[], []]);
  assert.deepEqual(Template.inspect(template, [makeCandidate("묵로객", "운무귀적결")], { desired: { target } }),
    [["별호 직접 입력값 확인", "고유 무공명 직접 입력값 확인"]]);
});
