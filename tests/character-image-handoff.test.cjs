"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Recommendations = require("../extension/src/character-recommendation-core.js");
const Prompts = require("../extension/src/character-prompt-core.js");
const Settings = require("../extension/src/image-settings-core.js");
const Images = require("../extension/src/image-api-core.js");

test("recommended traits and canonical source links reach each provider's image request without an extra text API call", () => {
  const input = { concept: "초능력자가 활동하는 현대 도시", worldbook: "히어로는 시민의 안전을 우선한다.",
    character: "기존 등장인물은 신입 구조 요원이다.", target: "차분한 성인 구조대원. 신입 요원의 선배.",
    appearance: "짧은 검은 머리와 회색 코트", scene: "시민을 돕는 장면", constraints: "글자는 넣지 않는다." };
  const suggested = Recommendations.recommend(input);
  const recommendation = Object.fromEntries(["appearance", "personality", "ability"].map(key => [key, suggested[key]]));
  recommendation.personality = "침착하고 신중하지만 위급할 때는 단호하다.";
  const sourceUrl = "https://zeta-ai.io/ko/plots/example-world/profile";
  const prompt = Prompts.buildCharacterPrompt(input, { recommendation,
    sources: [{ label: "캐릭터 설정", url: sourceUrl + "?fromRoom=true#settings" }] });
  for (const provider of Settings.PROVIDERS) {
    const built = Images.buildGenerationRequest({ providerId: provider.id, modelId: provider.models[0].id,
      operation: "generate", prompt }, "test-only-not-a-real-api-key");
    const body = JSON.parse(built.body);
    const sent = provider.id === "openai" ? body.prompt : body.input[0].text;
    assert.ok(sent.endsWith(prompt));
    for (const text of [input.target, input.appearance, ...Object.values(recommendation), sourceUrl]) assert.ok(sent.includes(text));
    assert.ok(!sent.includes("fromRoom="));
    assert.equal(body.images, undefined); // A source page link must not masquerade as an image attachment.
    if (provider.id !== "openai") assert.equal(body.input.length, 1);
  }
});

test("a separately attached reference image does not instruct the model to replace the requested new character", () => {
  const prompt = Prompts.buildCharacterPrompt({ concept: "현대 판타지", target: "내가 만들 새로운 성인 남성 탐정" },
    { recommendation: { appearance: "짙은 회색 코트", personality: "신중하고 침착하다", ability: "흔적 분석에 능하다" } });
  const referenceImage = { mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=" };
  for (const provider of Settings.PROVIDERS) {
    const built = Images.buildGenerationRequest({ providerId: provider.id, modelId: provider.models[0].id,
      operation: "reference", prompt, referenceImage }, "test-only-not-a-real-api-key");
    const body = JSON.parse(built.body);
    const sent = provider.id === "openai" ? body.prompt : body.input[0].text;
    assert.ok(sent.endsWith(prompt));
    assert.match(sent, /do not replace them with the person in the reference/);
    if (provider.id === "openai") assert.equal(body.images.length, 1);
    else assert.equal(body.input[1].data, referenceImage.dataBase64);
  }
});
