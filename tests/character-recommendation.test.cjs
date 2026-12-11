"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../extension/src/character-recommendation-core.js");
const Prompt = require("../extension/src/character-prompt-core.js");
const sample = () => ({ concept: "현대의 항구 도시", worldbook: "직업과 신분은 자유롭게 선택한다.", character: "기존 등장인물은 금발의 붉은 눈을 가진 우편 배달원이다.", target: "30대 기록관. 도서관에서 자료를 조사하는 역할." });

test("recommended player alternatives bind local drafts but never merge their incompatible identities", () => {
  const input = sample(), baseline = Core.recommend(input);
  assert.equal(Core.fingerprint({ ...input, recommendedProfile: "" }), Core.fingerprint(input));
  const recommendedProfile = "1. 마법 교사: 불꽃 마법을 쓴다.\n2. 비마법 전학생: 마법을 쓸 수 없다.";
  const result = Core.recommend({ ...input, recommendedProfile });
  assert.notEqual(result.inputFingerprint, baseline.inputFingerprint);
  for (const key of ["appearance", "personality", "ability"]) assert.equal(result[key], baseline[key]);
  assert.ok(result.warnings.some(text => /하나의 확정된 설정으로 합치지/.test(text)));
  const prompt = Prompt.buildCharacterPrompt({ ...input, recommendedProfile }, { recommendation: {
    appearance: result.appearance, personality: result.personality, ability: result.ability } });
  assert.ok(prompt.includes(recommendedProfile));
  assert.throws(() => Core.recommend({ ...input, recommendedProfile: "원".repeat(40000) }), /합계 40,000/);
});

test("an episode alone guides local era and ability limits and changing it invalidates the recommendation", () => {
  const fields = { episode: "현대 도시의 야간 도서관. 마법과 초능력은 존재하지 않는다.", target: "문서 보존 담당자", appearance: "검은 단발" };
  const result = Core.recommend(fields);
  assert.equal(result.appearance, fields.appearance);
  assert.match(result.ability, /초자연적 능력과 마법 효과는 새로 부여하지/);
  assert.notEqual(Core.fingerprint(fields), Core.fingerprint({ ...fields, episode: fields.episode + " 폭풍우가 친다." }));
  const prompt = Prompt.buildCharacterPrompt(fields, { recommendation: { appearance: result.appearance, personality: result.personality, ability: result.ability } });
  assert.ok(prompt.includes(fields.episode));
  assert.ok(prompt.includes(result.ability));
});

test("local recommendation gives three usable drafts and explains its rule-based limits", () => {
  const input = sample(), saved = structuredClone(input), result = Core.recommend(input);
  for (const field of ["appearance", "personality", "ability"]) {
    assert.ok(result[field].length > 20 && result[field].length <= Core.MAX_RECOMMENDATION_CHARS);
  }
  assert.match(result.ability, /관찰|자료/);
  assert.match(result.appearance, /재킷|셔츠/);
  assert.match(result.appearance, /짙은 갈색 머리/);
  assert.ok(result.rationale.length && result.warnings.some(text => /로컬 추천/.test(text)));
  assert.deepEqual(input, saved);
  assert.equal(result.inputFingerprint, Core.fingerprint(input));
});

test("existing NPC appearance and innate powers are not copied to the target", () => {
  const result = Core.recommend({ ...sample(), character: "금발, 붉은 눈, 염동력, 순간이동을 가진 왕." });
  assert.doesNotMatch(result.appearance + result.personality + result.ability, /금발|붉은 눈|염동력|순간이동|왕/);
});

test("an explicit appearance is preserved exactly for every recommendation variant", () => {
  const input = { ...sample(), appearance: "짧은 은발\n회색 눈. 흉터는 없다. <금속 장식> & 단추", target: "활발하고 장난기 많은 선배 기록관" };
  const first = Core.recommend(input), next = Core.recommend(input, { variant: 1 });
  assert.equal(first.appearance, input.appearance);
  assert.equal(next.appearance, input.appearance);
  assert.match(first.personality, /미소|손동작/);
  assert.match(next.personality, /눈썹|손짓/);
  assert.notEqual(next.ability, first.ability);
  assert.doesNotMatch(first.personality, /차분한|신중한|조용한/);
});

test("appearance and ability specified within target input take precedence over inferred details", () => {
  const result = Core.recommend({ ...sample(), target: "은발과 검은 코트를 입은 선배. 능력: 시간 정지. 하루 한 번만 사용 가능." });
  assert.match(result.appearance, /지정한 외형.*유지/);
  assert.match(result.ability, /사용 조건|명시된 제한/);
  assert.doesNotMatch(result.ability, /하루 두 번|더 강|염동/);
});

test("negative supernatural rules stay conservative even when the source mentions fantasy", () => {
  for (const worldbook of ["마법 없는 현실 세계다.", "초능력은 존재하지 않는다. 판타지 영화는 허구다.", "이곳에서는 마법 사용이 금지된다."]) {
    const result = Core.recommend({ ...sample(), concept: "현대 도시", worldbook, target: "학생을 가르치는 선배" });
    assert.match(result.ability, /새로 부여하지 않는다/);
    assert.doesNotMatch(result.ability, /보호 마법을 사용|순간이동한다|치유 마법을 사용/);
  }
});

test("explicit supernatural worlds receive a concrete new power candidate with limits", () => {
  const result = Core.recommend({ ...sample(), concept: "초능력자가 존재하는 현대 판타지", target: "전직 히어로인 선배" });
  assert.match(result.ability, /위험 감지/);
  assert.match(result.ability, /범위 밖|여러 자극/);
  assert.match(result.ability, /원작의 확정 설정 아님/);
  assert.match(Core.recommend({ concept: "마법을 사용할 수 있는 중세 왕국", target: "사람을 돌보는 치유사" }).ability, /치유 마법.*중상·질병/);
});

test("ambiguous power mentions or explicit bans do not activate a supernatural recommendation", () => {
  assert.match(Core.recommend({ concept: "판타지 소설이 인기 있는 도시", target: "히어로가 되고 싶은 학생" }).ability, /새로운 초능력은 정하지/);
  assert.match(Core.recommend({ concept: "초능력자가 존재하는 현대 세계", target: "전직 히어로", constraints: "초능력 금지" }).ability, /새로 부여하지 않는다/);
});

test("concrete personality actions follow positive traits instead of a negated opposite", () => {
  const result = Core.recommend({ ...sample(), target: "명랑하지 않고 차분한 선배" });
  assert.match(result.personality, /말의 속도|시선을 멈추/);
  assert.doesNotMatch(result.personality, /작은 미소와 열린/);
});

test("mixed eras do not automatically pick incompatible technology or equipment", () => {
  const result = Core.recommend({ ...sample(), concept: "중세 왕국과 미래 우주 도시가 함께 나온다.", worldbook: "각 지역의 장비는 서로 반입할 수 없다." });
  assert.ok(result.warnings.some(text => /서로 다른 시대/.test(text)));
  assert.match(result.appearance, /시대.*확정하지/);
  assert.doesNotMatch(result.appearance, /레이저|우주복|판금 갑옷/);
});

test("a character-only source remains usable without treating that NPC's powers as world rules", () => {
  const result = Core.recommend({ character: "마법으로 하늘을 나는 붉은 머리의 기사", target: "성문을 지키는 경비" });
  assert.ok(result.warnings.some(text => /세계관 본문이 없어/.test(text)));
  assert.doesNotMatch(result.appearance + result.ability, /붉은 머리|하늘을 날|마법으로/);
});

test("fingerprints use complete source and every desired field to invalidate stale drafts", () => {
  const input = sample(), original = Core.fingerprint(input);
  for (const key of ["concept", "worldbook", "character", "target", "appearance", "scene", "constraints"]) {
    assert.notEqual(Core.fingerprint({ ...input, [key]: `${input[key] || ""} 변경` }), original);
  }
  const long = { ...input, worldbook: "설정".repeat(9000) };
  const first = Core.recommend(long);
  assert.ok(first.inputFingerprint.includes(long.worldbook));
  assert.notEqual(Core.fingerprint({ ...long, worldbook: long.worldbook + "끝" }), first.inputFingerprint);
  assert.doesNotThrow(() => Core.fingerprint({ ...input, target: "", appearance: "가".repeat(601) }));
  assert.notEqual(Core.fingerprint({ ...input, target: "" }), original);
});

test("invalid inputs and overflow fail without silently cutting or reflecting secret-like extras", () => {
  assert.throws(() => Core.recommend({ concept: "세계관" }), /역할·성격·관계/);
  assert.throws(() => Core.recommend({ target: "기록관" }), /하나 이상/);
  assert.throws(() => Core.recommend({ ...sample(), apiKey: "never-reflect-this" }), error => /형식/.test(error.message) && !error.message.includes("never-reflect-this"));
  assert.throws(() => Core.recommend({ ...sample(), appearance: 4 }), /글자로/);
  assert.throws(() => Core.recommend({ ...sample(), appearance: "가".repeat(601) }), /자동으로 자르지/);
  assert.throws(() => Core.recommend({ ...sample(), concept: "가".repeat(20001), worldbook: "나".repeat(20000) }), /40,000/);
  for (const variant of [-1, 0.2, NaN, "1", Infinity]) assert.throws(() => Core.recommend(sample(), { variant }), /0 이상의 정수/);
});

test("collected lorebook links are not evidence of an era, while manually added prose is retained", () => {
  const sources = [{ label: "설정집", url: "https://zeta-ai.io/ko/lorebooks/SF-world" }];
  const worldbook = `설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.\n설정집 1: ${sources[0].url}`;
  const input = { worldbook, target: "사람을 돌보는 치유사" };
  const linked = Core.recommend(input, { sources });
  assert.match(linked.appearance, /시대는 새로 확정하지 않는다/);
  assert.ok(linked.warnings.some(text => /세계관 본문이 없어/.test(text)));
  assert.ok(linked.warnings.some(text => /링크만 수집/.test(text)));
  assert.equal(linked.inputFingerprint, Core.fingerprint(input));
  const manual = Core.recommend({ ...input, worldbook: `${worldbook}\n마법을 사용할 수 있는 중세 왕국` }, { sources });
  assert.match(manual.ability, /치유 마법/);
  assert.doesNotMatch(manual.appearance, /시대는 새로 확정하지 않는다/);
  assert.ok(!manual.warnings.some(text => /세계관 본문이 없어/.test(text)));
  assert.equal(input.worldbook, worldbook);
});

test("browser UMD works with no network, Chrome, storage or AI API modules", () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/character-prompt-core.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/character-recommendation-core.js"), "utf8"), context);
  assert.equal(typeof context.ZetaCharacterRecommendationCore.recommend, "function");
  assert.ok(context.ZetaCharacterRecommendationCore.recommend(sample()).ability);
});

test("recommendations reject empty forms and fingerprints ignore only their blank template labels", () => {
  const empty = { ...sample(), ...Prompt.CHARACTER_TEMPLATES };
  assert.throws(() => Core.recommend(empty), /역할·성격·관계/);
  assert.equal(Core.fingerprint(empty), Core.fingerprint({ ...sample(), target: "" }));
  const filled = { ...empty,
    target: empty.target.replace("역할·직업: ", "역할·직업: 기록관").replace("성격·말투: ", "성격·말투: 차분함"),
    appearance: empty.appearance.replace("머리·눈: ", "머리·눈: 짧은 은발, 회색 눈") };
  const clean = { ...sample(), target: "역할·직업: 기록관\n성격·말투: 차분함", appearance: "머리·눈: 짧은 은발, 회색 눈" };
  assert.equal(Core.fingerprint(filled), Core.fingerprint(clean));
  const result = Core.recommend(filled);
  assert.deepEqual(result, Core.recommend(clean));
  assert.equal(result.appearance, clean.appearance);
  assert.notEqual(result.inputFingerprint, Core.fingerprint(empty));
  assert.ok(!result.ability.includes("목표·배경:"));
});

test("recommendation cleanup preserves free text and raw size limits before removing template lines", () => {
  const free = "기록관\r\n  직접 작성한 설명\r\n머리·눈:";
  assert.equal(Core.recommend({ ...sample(), target: free }).inputFingerprint, Core.fingerprint({ ...sample(), target: free }));
  assert.ok(Core.fingerprint({ ...sample(), target: free }).includes("머리·눈:"));
  assert.throws(() => Core.recommend({ ...sample(), target: "이름: \n".repeat(240) + "역할·직업: 기록관" }), /글자 한도/);
  assert.throws(() => Core.recommend({ ...sample(), appearance: "머리·눈: \n".repeat(100) }), /글자 한도/);
});
