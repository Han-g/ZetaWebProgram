"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Recommendations = require("../extension/src/character-recommendation-core.js");
const Prompts = require("../extension/src/character-prompt-core.js");

function assertRequiredImageReference(prompt) {
  assert.match(prompt, /\[캐릭터 이미지 필수 참고\]/);
  assert.match(prompt, /이미지[\s\S]*반드시/);
  assert.match(prompt, /첨부 이미지|첨부된 참조 이미지/);
  assert.match(prompt, /첨부[\s\S]*요청/);
}

test("five long lorebooks remain local while their links appear in a compact image prompt", () => {
  const sources = [{ label: "캐릭터 프로필", url: "https://zeta-ai.io/ko/plots/linked-world/profile" },
    ...Array.from({ length: 5 }, (_, index) => ({ label: `설정집 ${index + 1}`, url: `https://zeta-ai.io/ko/lorebooks/book-${index + 1}` }))];
  const books = sources.slice(1).map((source, index) => `[연결 설정집 ${index + 1}]\n출처: ${source.url}\n${`본문 전용 기록 ${index + 1}. `.repeat(600)}`);
  const input = { concept: "바다 위 도시", character: "기존 인물은 항해사이다.", worldbook: books.join("\n\n"),
    target: "차분한 성인 기록관", constraints: "항상 파란 제복을 유지한다." };
  const original = input.worldbook;
  assert.ok(original.length > 30000 && original.length < 40000);
  const suggested = Recommendations.recommend(input);
  const recommendation = Object.fromEntries(["appearance", "personality", "ability"].map(key => [key, suggested[key]]));
  const prompt = Prompts.buildCharacterPrompt(input, { sources, recommendation });
  assert.equal(Prompts.MAX_PROMPT_CHARS, 15000);
  assert.ok(prompt.length <= 6000);
  assert.equal(input.worldbook, original);
  for (const source of sources) assert.ok(prompt.includes(source.url));
  assertRequiredImageReference(prompt);
  for (const book of books) assert.ok(!prompt.includes(book));
  assert.ok(prompt.includes(input.target));
  assert.ok(prompt.includes(input.constraints));
});

test("recommended traits and canonical source links reach the local image prompt", () => {
  const input = { concept: "초능력자가 활동하는 현대 도시", worldbook: "히어로는 시민의 안전을 우선한다.",
    character: "기존 등장인물은 신입 구조 요원이다.", target: "차분한 성인 구조대원. 신입 요원의 선배.",
    appearance: "짧은 검은 머리와 회색 코트", scene: "시민을 돕는 장면", constraints: "글자는 넣지 않는다." };
  const suggested = Recommendations.recommend(input);
  const recommendation = Object.fromEntries(["appearance", "personality", "ability"].map(key => [key, suggested[key]]));
  recommendation.personality = "침착하고 신중하지만 위급할 때는 단호하다.";
  const sourceUrl = "https://zeta-ai.io/ko/plots/example-world/profile";
  const prompt = Prompts.buildCharacterPrompt(input, { recommendation,
    sources: [{ label: "캐릭터 설정", url: sourceUrl + "?fromRoom=true#settings" }] });
  for (const text of [input.target, input.appearance, ...Object.values(recommendation), sourceUrl]) assert.ok(prompt.includes(text));
  assert.ok(!prompt.includes("fromRoom="));
  assertRequiredImageReference(prompt);
});

test("a separately attached reference image does not instruct the model to replace the requested new character", () => {
  const prompt = Prompts.buildCharacterPrompt({ concept: "현대 판타지", target: "내가 만들 새로운 성인 남성 탐정" },
    { recommendation: { appearance: "짙은 회색 코트", personality: "신중하고 침착하다", ability: "흔적 분석에 능하다" },
      sources: [{ url: "https://zeta-ai.io/ko/plots/reference-detective/profile" }] });
  assertRequiredImageReference(prompt);
  assert.match(prompt, /내가 만들 새로운 성인 남성 탐정/);
  assert.match(prompt, /참고 인물을 주인공으로 대체하거나/);
  assert.match(prompt, /참고 이미지 첨부를 요청/);
});

test("the former 6211-character case stays under budget without cutting authored text", () => {
  const sources = [{ url: "https://zeta-ai.io/ko/plots/11111111-1111-4111-8111-111111111111/profile" },
    ...Array.from({ length: 5 }, (_, n) => ({ url: `https://zeta-ai.io/ko/lorebooks/22222222-2222-4222-8222-22222222222${n}` }))];
  const input = {
    concept: `선택한 추천 결과의 세계관 요약 · 원문 검증 결과가 아님:\n${"가".repeat(800)}`,
    character: `선택한 추천 결과의 기존 등장인물 요약 · 새 이미지의 주인공이 아님:\n${"나".repeat(800)}`,
    worldbook: "", target: "다".repeat(394), appearance: "라".repeat(400), scene: "마".repeat(200), constraints: "바".repeat(200)
  };
  const recommendation = { appearance: input.appearance, personality: "사".repeat(400), ability: "아".repeat(400) };
  const before = structuredClone({ input, sources, recommendation });
  const budget = Prompts.analyzeCharacterPrompt(input, { sources, recommendation });
  const prompt = Prompts.buildCharacterPrompt(input, { sources, recommendation });
  assert.equal(budget.prompt, prompt);
  assert.equal(budget.totalChars, prompt.length);
  assert.equal(budget.parts.reduce((sum, part) => sum + part.chars, 0), prompt.length);
  assert.equal(budget.deduplicatedAppearance, true);
  assert.equal(budget.excessChars, 0);
  assert.equal(budget.withinLimit, true);
  assert.ok(prompt.length < 6000);
  for (const text of [...Object.values(input), ...Object.values(recommendation)].filter(Boolean)) assert.ok(prompt.includes(text));
  assert.equal(prompt.split(input.appearance).length - 1, 1);
  for (const { url } of sources) assert.equal(prompt.split(url).length - 1, 1);
  assertRequiredImageReference(prompt);
  assert.deepEqual({ input, sources, recommendation }, before);
});
