"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Prompt = require("../extension/src/character-prompt-core.js");
const Export = require("../extension/src/character-prompt-export-core.js");
const metadata = { exportedAt: "2026-12-08T01:02:03.004Z", extensionVersion: "0.23.0" };
function fixture(overrides = {}) {
  const input = {
    fields: { episode: "", concept: "증기 기관을 쓰는 항구 도시", worldbook: "마법은 존재하지 않는다.", character: "경비대장 서윤",
      target: "이름: 하린\n역할·직업: 항구 기록관", appearance: "남색 외투와 수첩", scene: "상반신 초상", constraints: "현대 전자 기기 제외" },
    recommendation: { appearance: "검은 단발", personality: "신중하며 관찰력이 높다.", ability: "필체를 비교한다." },
    selectedDesign: null, sources: [{ label: "캐릭터 설정", url: "https://zeta-ai.io/ko/plots/public-test/profile" }],
    profileImages: [], ...overrides
  };
  const effective = input.selectedDesign ? { ...input.fields,
    concept: input.selectedDesign.referenceSummary.concept ? `선택한 추천 결과의 세계관 요약 · 원문 검증 결과가 아님:\n${input.selectedDesign.referenceSummary.concept}` : input.fields.concept,
    character: input.selectedDesign.referenceSummary.character ? `선택한 추천 결과의 기존 등장인물 요약 · 새 이미지의 주인공이 아님:\n${input.selectedDesign.referenceSummary.character}` : input.fields.character,
    worldbook: input.selectedDesign.referenceSummary.concept ? "" : input.fields.worldbook } : input.fields;
  input.imagePrompt = Prompt.buildCharacterPrompt(effective, { recommendation: input.recommendation, sources: input.sources });
  return input;
}
function selectedDesign() {
  return { id: "candidate-2", title: "항구 기록관", requestId: "design-0123456789abcdef",
    referenceSummary: { concept: "증기 기관의 항구", character: "경비대장 서윤" },
    rationale: "기존 인물과 협력하는 역할 제안", uncertainties: ["동료 관계는 창작 제안"] };
}

test("portable files retain all recommended player profiles even with a selected NPC summary", () => {
  const inputFields = { ...fixture().fields, recommendedProfile: "[추천 대화 프로필 1]\n전학생\n\n[추천 대화 프로필 2]\n전담 교사" };
  const input = fixture({ fields: inputFields, selectedDesign: selectedDesign() });
  const files = Export.createFiles(input, metadata);
  assert.equal(files.document.fields.recommendedProfile, inputFields.recommendedProfile);
  assert.ok(files.txt.text.includes(inputFields.recommendedProfile));
  assert.ok(files.txt.text.includes(input.selectedDesign.referenceSummary.character));
  assert.equal(files.txt.text, input.imagePrompt);
  assert.match(files.txt.text, /상호 배타적인/);
});

test("empty imported AI summaries retain original source and all profiles when exporting the current UI prompt", () => {
  for (const referenceSummary of [{ concept: "", character: "" }, { concept: "짧은 도시 요약", character: "" }, { concept: "", character: "짧은 인물 요약" }]) {
    const inputFields = { ...fixture().fields, recommendedProfile: "1. 신입 기록관\n2. 숙련 경비병" };
    const input = fixture({ fields: inputFields, selectedDesign: { ...selectedDesign(), referenceSummary } });
    const files = Export.createFiles(input, metadata);
    assert.equal(files.txt.text, input.imagePrompt);
    assert.deepEqual(files.document.fields, inputFields);
    assert.ok(files.txt.text.includes(inputFields.target));
    assert.ok(files.txt.text.includes(inputFields.appearance));
    assert.ok(files.txt.text.includes(inputFields.recommendedProfile));
    if (!referenceSummary.concept) {
      assert.ok(files.txt.text.includes(inputFields.concept));
      assert.ok(files.txt.text.includes(inputFields.worldbook));
    }
    if (!referenceSummary.character) assert.ok(files.txt.text.includes(inputFields.character));
  }
});

test("portable JSON and exact TXT use versioned schemas and a fixed safe download path", () => {
  const input = fixture();
  const before = structuredClone(input), files = Export.createFiles(input, metadata);
  assert.deepEqual(input, before);
  assert.equal(files.txt.text, input.imagePrompt);
  assert.equal(files.txt.filename, "ZetaWebProgram/characters/zeta-character-2026-12-08T01-02-03-004Z.txt");
  const document = JSON.parse(files.json.text);
  assert.equal(document.kind, "zeta-character-design");
  assert.equal(document.schemaVersion, 1);
  assert.equal(document.extensionVersion, metadata.extensionVersion);
  assert.equal(document.exportedAt, metadata.exportedAt);
  assert.deepEqual(document.fields, input.fields);
  assert.deepEqual(document.recommendation, input.recommendation);
  assert.equal(document.imagePrompt, files.txt.text);
  assert.match(files.txt.text, /\[캐릭터 이미지 필수 참고\]/);
  assert.match(document.imagePrompt, /첨부[\s\S]*요청/);
  assert.deepEqual(document.profileImages, []);
  assert.equal(document.selectedDesign, null);
  assert.match(document.referenceNotice, /이미지 파일이나 API 첨부 상태를 포함하지 않/);
});

test("advisory-length overflow exports full source, required image instructions and final prompt unchanged", () => {
  const fields = { ...fixture().fields, concept: "설".repeat(20000), character: "인".repeat(20000), worldbook: "" };
  const input = fixture({ fields }), before = structuredClone(input);
  const report = Prompt.analyzeCharacterPrompt(fields, { recommendation: input.recommendation, sources: input.sources });
  assert.equal(report.withinLimit, false);
  assert.ok(report.totalChars > 40000);
  const files = Export.createFiles(input, metadata), restored = JSON.parse(files.json.text);
  assert.equal(files.txt.text, report.prompt);
  assert.equal(restored.imagePrompt, files.txt.text);
  assert.deepEqual(restored.fields, fields);
  assert.match(restored.imagePrompt, /\[캐릭터 이미지 필수 참고\]/);
  assert.ok(restored.imagePrompt.includes(fields.concept));
  assert.ok(restored.imagePrompt.includes(fields.character));
  assert.deepEqual(input, before);
});

test("selected AI summary and original reference text both survive export without truncation", () => {
  const fields = { ...fixture().fields, concept: "설".repeat(12000), worldbook: "집".repeat(16000), character: "인".repeat(12000) };
  const input = fixture({ fields, selectedDesign: selectedDesign() });
  const files = Export.createFiles(input, metadata), document = JSON.parse(files.json.text);
  assert.deepEqual(document.fields, fields);
  assert.deepEqual(document.selectedDesign, input.selectedDesign);
  assert.ok(document.imagePrompt.includes(input.selectedDesign.referenceSummary.concept));
  assert.equal(document.imagePrompt.includes(fields.concept), false);
  assert.equal(document.fields.concept.length + document.fields.worldbook.length + document.fields.character.length, 40000);
  assert.throws(() => Export.createFiles({ ...input, fields: { ...fields, concept: fields.concept + "x" } }, metadata), /40,000자/);
});

test("JSON preserves literal user text and valid public image URL metadata without embedding bytes", () => {
  const fields = { ...fixture().fields, target: "이름: \"하린\"\n특징: <script>문자</script> 🌠" };
  const sourceUrl = fixture().sources[0].url;
  const input = fixture({ fields, profileImages: [{
    url: "https://image.zeta-ai.io/profile-image/plot-one/photo-one.webp?token=must-not-export#preview", sourceUrl, label: "기본 이미지"
  }] });
  const document = Export.createFiles(input, metadata).document;
  assert.equal(document.fields.target, fields.target);
  assert.equal(document.profileImages[0].url, "https://image.zeta-ai.io/profile-image/plot-one/photo-one.webp");
  assert.equal(JSON.stringify(document).includes("must-not-export"), false);
  assert.equal(Object.hasOwn(document, "imageBytes"), false);
  assert.equal(Object.hasOwn(document, "apiKey"), false);
});

test("link-only lorebooks export every URL and a body-not-collected notice with optional user text", () => {
  const sources = Array.from({ length: 5 }, (_, n) => ({ label: `설정집 ${n + 1}`, url: `https://zeta-ai.io/ko/lorebooks/source-${n + 1}` }));
  const worldbook = "설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.\n"
    + sources.map((source, n) => `설정집 ${n + 1}: ${source.url}`).join("\n") + "\n직접 작성한 추가 규칙";
  const input = fixture({ fields: { ...fixture().fields, worldbook }, sources });
  const document = Export.createFiles(input, metadata).document;
  assert.equal(document.fields.worldbook, worldbook);
  assert.deepEqual(document.sources.map(source => source.url), sources.map(source => source.url));
  assert.match(document.lorebookNotice, /링크만 수집하며 본문을 자동으로 읽지 않/);
  assert.match(document.lorebookNotice, /사용자가 직접 제공한 텍스트/);
  for (const source of sources) assert.ok(document.imagePrompt.includes(source.url));
  assert.equal(document.imagePrompt.includes("직접 작성한 추가 규칙"), false);
});

test("unknown payload keys and arbitrary images cannot leak keys, memories or files into exports", () => {
  const valid = fixture();
  for (const extra of [{ apiKey: "secret" }, { memories: [{ text: "pinned" }] }, { imageBytes: "base64" }]) {
    assert.throws(() => Export.createFiles({ ...valid, ...extra }, metadata), /형식/);
    assert.throws(() => Export.createFiles({ ...valid, fields: { ...valid.fields, ...extra } }, metadata), /형식/);
  }
  const sourceUrl = valid.sources[0].url;
  for (const url of ["data:image/png;base64,abc", "file:///C:/private.png", "https://example.com/profile-image/a/b.png",
    "https://image.zeta-ai.io/private/a/b.png", "https://user:secret@image.zeta-ai.io/profile-image/a/b.png"]) {
    assert.throws(() => Export.createFiles({ ...valid, profileImages: [{ url, sourceUrl, label: "참고" }] }, metadata));
  }
  assert.throws(() => Export.createFiles({ ...valid, profileImages: [{ url: "https://image.zeta-ai.io/profile-image/a/b.png",
    sourceUrl: "https://zeta-ai.io/ko/plots/unrelated/profile", label: "참고" }] }, metadata), /공개 프로필/);
});

test("export refuses blank, stale, arbitrary or ungenerated final prompts", () => {
  const valid = fixture();
  for (const imagePrompt of ["", "아무 이미지나 그려 줘", valid.imagePrompt + "추가", null]) {
    assert.throws(() => Export.createFiles({ ...valid, imagePrompt }, metadata), /프롬프트가 다릅니다/);
  }
  assert.throws(() => Export.createFiles({ ...valid, fields: { ...valid.fields, target: "다른 캐릭터" } }, metadata), /다릅니다/);
  assert.throws(() => Export.createFiles({ ...valid, recommendation: { ...valid.recommendation, ability: "새 능력" } }, metadata), /다릅니다/);
  assert.throws(() => Export.createFiles({ ...valid, fields: { ...valid.fields, target: "" } }, metadata), /역할·성격·관계/);
});

test("metadata and candidate format are checked without accepting caller-controlled filenames", () => {
  const valid = fixture();
  for (const meta of [{ ...metadata, filename: "../../private.json" }, { ...metadata, extensionVersion: "secret-token" },
    { ...metadata, exportedAt: "2026-02-30T01:02:03.004Z" }, { ...metadata, exportedAt: "../.." }]) {
    assert.throws(() => Export.createFiles(valid, meta));
  }
  const selected = fixture({ selectedDesign: selectedDesign() });
  assert.throws(() => Export.createFiles({ ...selected, selectedDesign: { ...selected.selectedDesign, id: "../secret" } }, metadata), /식별자/);
  assert.throws(() => Export.createFiles({ ...selected, selectedDesign: { ...selected.selectedDesign, apiKey: "secret" } }, metadata), /형식/);
});

test("deduplicated full prompt and original duplicate field values both survive TXT and JSON export", () => {
  const sources = [{ label: "캐릭터 설정", url: "https://zeta-ai.io/ko/plots/11111111-1111-4111-8111-111111111111/profile" },
    ...Array.from({ length: 5 }, (_, n) => ({ label: "설정집", url: `https://zeta-ai.io/ko/lorebooks/22222222-2222-4222-8222-22222222222${n}` }))];
  const fields = {
    episode: "",
    concept: `선택한 추천 결과의 세계관 요약 · 원문 검증 결과가 아님:\n${"가".repeat(800)}`,
    character: `선택한 추천 결과의 기존 등장인물 요약 · 새 이미지의 주인공이 아님:\n${"나".repeat(800)}`,
    worldbook: "", target: "다".repeat(394), appearance: "라".repeat(400), scene: "마".repeat(200), constraints: "바".repeat(200)
  };
  const recommendation = { appearance: fields.appearance, personality: "사".repeat(400), ability: "아".repeat(400) };
  const input = fixture({ fields, recommendation, sources });
  const before = structuredClone(input), budget = Prompt.analyzeCharacterPrompt(fields, { sources, recommendation });
  const files = Export.createFiles(input, metadata), document = JSON.parse(files.json.text);
  assert.equal(budget.excessChars, 0);
  assert.equal(budget.totalChars, files.txt.text.length);
  assert.equal(files.txt.text, budget.prompt);
  assert.equal(document.imagePrompt, files.txt.text);
  assert.deepEqual(document.fields, fields);
  assert.deepEqual(document.recommendation, recommendation);
  assert.deepEqual(document.sources, sources);
  assert.equal(document.fields.appearance, document.recommendation.appearance);
  assert.equal(files.txt.text.split(fields.appearance).length - 1, 1);
  for (const { url } of sources) assert.equal(files.txt.text.split(url).length - 1, 1);
  for (const value of Object.values(fields).filter(Boolean)) assert.ok(files.txt.text.includes(value));
  assert.match(files.txt.text, /\[캐릭터 이미지 필수 참고\]/);
  assert.match(files.txt.text, /첨부[\s\S]*요청/);
  assert.deepEqual(input, before);
});

test("episode references survive selected-summary exports and old v1 input gains an empty episode only", () => {
  const oldInput = fixture(); delete oldInput.fields.episode;
  const oldFiles = Export.createFiles(oldInput, metadata);
  assert.equal(oldFiles.document.fields.episode, "");
  assert.equal(oldFiles.document.creativity, "balanced");
  assert.equal(oldFiles.txt.text, oldInput.imagePrompt);
  const input = fixture({ fields: { ...fixture().fields, episode: "야간 도서관에서 금지 문서를 발견한다.\n선택한 에피소드 원문" }, selectedDesign: selectedDesign() });
  const files = Export.createFiles(input, metadata);
  assert.equal(files.document.fields.episode, input.fields.episode);
  assert.ok(files.txt.text.includes(input.fields.episode));
  assert.equal(files.document.imagePrompt, files.txt.text);
  for (const creativity of ["faithful", "balanced", "expansive"]) {
    assert.equal(Export.createFiles({ ...input, creativity }, metadata).document.creativity, creativity);
  }
  assert.throws(() => Export.createFiles({ ...input, creativity: "anything" }, metadata), /창작 범위/);
});
