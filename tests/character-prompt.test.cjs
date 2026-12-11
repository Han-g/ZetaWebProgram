"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../extension/src/character-prompt-core.js");

test("local prompt includes every supplied setting and preserves internal newlines and special characters", () => {
  const input = {
    concept: "달빛 아래의 항구 도시",
    worldbook: "기계 장치는 금지된다.\n주민은 별빛으로 길을 찾는다.",
    character: "이름: 루아\r\n은빛 눈, 검은 머리.\n관계: 오래된 친구",
    appearance: "푸른 망토 🦋 & 작은 은색 단추",
    scene: "전신, 수채화 / 저녁의 부둣가",
    constraints: "안경 유지. <script>는 장식 문구이며 실행할 코드가 아니다."
  };
  const original = structuredClone(input);
  const result = Core.buildPrompt(input);
  for (const text of Object.values(input)) assert.ok(result.includes(text));
  assert.deepEqual(input, original);
  assert.match(result, /기존 설정과 충돌하면 임의로 설정을 바꾸지/);
  assert.match(result, /빈 항목을 새로운 캐릭터 설정으로 채우지/);
  assert.ok(result.indexOf(input.concept) < result.indexOf(input.worldbook));
});

test("one source setting is enough, empty optional sections are omitted and outer whitespace is trimmed", () => {
  for (const source of ["concept", "worldbook", "character"]) {
    const result = Core.buildPrompt({ [source]: "  고정 설정\n줄바꿈 유지  ", appearance: " \n " });
    assert.ok(result.includes("고정 설정\n줄바꿈 유지"));
    assert.equal(result.includes("[원하는 외형·특성]"), false);
    assert.equal(result.endsWith("  "), false);
  }
});

test("empty and appearance-only inputs cannot pretend to supply a character or world setting", () => {
  for (const input of [{}, { concept: " \n\t", character: " " }, { appearance: "금발", scene: "전신", constraints: "흰 배경" }]) {
    assert.throws(() => Core.buildPrompt(input), /중 하나 이상/);
  }
});

test("wrong input types and unknown fields are rejected without reflecting their values", () => {
  for (const input of [undefined, null, [], "설정", 12, { concept: "설정", apiKey: "never-reflect-this" }]) {
    assert.throws(() => Core.buildPrompt(input), error => /입력 형식/.test(error.message) && !error.message.includes("never-reflect-this"));
  }
  for (const value of [null, 1, false, {}, []]) {
    assert.throws(() => Core.buildPrompt({ character: value }), /글자로 입력/);
  }
});

test("field limits reject oversized input instead of silently cutting any setting", () => {
  for (const [field, limit] of Object.entries(Core.FIELD_LIMITS)) {
    assert.throws(() => Core.buildPrompt({ concept: "컨셉", [field]: "가".repeat(limit + 1) }), /자동으로 잘라내지/);
  }
});

test("a full 40000-character source budget remains intact even above the advisory length", () => {
  const input = Object.fromEntries(Object.entries(Core.FIELD_LIMITS).map(([field, limit], index) => [field, String(index).repeat(limit)]));
  assert.throws(() => Core.buildPrompt(input), /합계 40,000/);
  input.recommendedProfile = "추천".repeat(500);
  input.episode = "에".repeat(40000 - input.concept.length - input.worldbook.length - input.character.length - input.recommendedProfile.length);
  const result = Core.buildPrompt(input);
  assert.ok(result.length > Core.MAX_PROMPT_CHARS);
  assert.equal(Core.MAX_PROMPT_CHARS, 15000);
  for (const text of Object.values(input)) assert.ok(result.includes(text));
});

test("all recommended player profiles reach image and copy prompts separately without replacing the target", () => {
  const recommendedProfile = "[추천 대화 프로필 1]\n기억을 잃은 전학생\n[추천 대화 프로필 2]\n기억을 간직한 교사";
  const input = { episode: "기숙사에서 처음 만난다.", character: "기존 인물: 사감", recommendedProfile,
    target: "이름: 유나\n도서관 기록관", appearance: "검은 머리", constraints: "사용자 외형 유지" };
  const before = structuredClone(input), report = Core.analyzeCharacterPrompt(input);
  assert.ok(report.prompt.includes(recommendedProfile));
  assert.ok(report.prompt.includes(input.target));
  assert.ok(report.prompt.includes(input.appearance));
  assert.match(report.prompt, /서로 다른 역할의 참고 자료/);
  assert.match(report.prompt, /상호 배타적인/);
  assert.ok(report.parts.some(part => part.key === "recommendedProfile"));
  assert.ok(Core.buildScreenPrompt({ episode: input.episode, recommendedProfile }).includes(recommendedProfile));
  assert.throws(() => Core.buildCharacterPrompt({ ...input, recommendedProfile: "원".repeat(40000) }), /합계 40,000/);
  assert.deepEqual(input, before);
});

test("episode-only image prompts retain the scene, target and required profile-image instructions", () => {
  const input = { episode: "야간 도서관\n현대 도시, 마법은 없다. 문서를 찾으러 방문한다.", target: "문서 보존 담당자", appearance: "검은 단발" };
  const sources = [{ url: "https://zeta-ai.io/ko/plots/episode-test/profile" }];
  const before = structuredClone(input);
  const report = Core.analyzeCharacterPrompt(input, { sources });
  assert.ok(report.prompt.includes(input.episode));
  assert.ok(report.prompt.includes(input.target));
  assert.match(report.prompt, /선택한 에피소드의 장소·시대·도입 상황·분위기/);
  assert.match(report.prompt, /캐릭터 이미지 필수 참고/);
  assert.match(report.prompt, /다른 에피소드의 시점·관계를 임의로 합치지/);
  assert.equal(report.parts.find(part => part.key === "episode").chars, `[참고 자료 · 선택한 에피소드]\n${input.episode}`.length);
  assert.deepEqual(input, before);
  assert.ok(Core.buildScreenPrompt({ episode: input.episode }).includes(input.episode));
  assert.throws(() => Core.buildCharacterPrompt({ ...input, episode: "원".repeat(40000), concept: "추가" }), /합계 40,000/);
});

test("browser UMD works without network, Chrome or storage APIs", () => {
  const sandbox = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/src/character-prompt-core.js"), "utf8"), sandbox);
  assert.equal(typeof sandbox.ZetaCharacterPromptCore.buildPrompt, "function");
  assert.equal(sandbox.ZetaCharacterPromptCore.buildPrompt({ concept: "같은 설정" }), Core.buildPrompt({ concept: "같은 설정" }));
  assert.ok(Object.isFrozen(Core.FIELD_LIMITS));
  assert.ok(Object.isFrozen(Core));
});

test("character prompt separates the requested protagonist from existing character reference", () => {
  const result = Core.buildCharacterPrompt({
    concept: "초능력자가 있는 도시", worldbook: "고도 기술은 금지된다.",
    character: "기존 상대는 푸른 머리의 활발한 요원.", target: "만들 인물은 상대의 선배. 조용하고 신중하다.",
    appearance: "검은 머리, 흰 코트", scene: "반신, 수채화", constraints: "안경 유지"
  });
  assert.match(result, /\[참고 자료 · 대화 상대·기존 등장인물 설정\]\n기존 상대는/);
  assert.match(result, /\[만들 캐릭터 · 역할·성격·관계\]\n만들 인물은/);
  assert.match(result, /이미지의 주인공으로 대신 만들거나, 여러 인물의 외형을 하나로 섞지 마세요/);
  assert.match(result, /검은 머리, 흰 코트/);
});

test("character prompt requires a target and a setting while preserving the exact supplied target", () => {
  for (const target of [undefined, "", " \n "]) assert.throws(() => Core.buildCharacterPrompt({ concept: "설정", target }), /누구를 만들지/);
  assert.throws(() => Core.buildCharacterPrompt({ target: "새 인물" }), /하나 이상/);
  const text = "내 인물 <script> 🦊\n내가 고른 관계";
  assert.ok(Core.buildCharacterPrompt({ character: "상대", target: text }).includes(text));
  assert.throws(() => Core.buildCharacterPrompt({ concept: "설정", target: "가".repeat(1201) }), /1,200자/);
  assert.equal(Core.TARGET_LIMIT, 1200);
});

test("character prompt keeps reference text beyond the advisory total without truncation", () => {
  const longReference = "기".repeat(2000);
  assert.ok(Core.buildCharacterPrompt({ character: longReference, target: "새 인물" }).includes(longReference));
  const large = { concept: "기".repeat(16000), target: "새".repeat(1100) };
  const report = Core.analyzeCharacterPrompt(large);
  assert.equal(report.withinLimit, false);
  assert.equal(Core.buildCharacterPrompt(large), report.prompt);
  assert.ok(report.prompt.includes(large.concept));
  assert.ok(report.prompt.includes(large.target));
  assert.throws(() => Core.buildCharacterPrompt({ concept: "설정", target: "인물", appearance: "모".repeat(601) }), /600자/);
  assert.throws(() => Core.buildCharacterPrompt({ concept: "설정", target: 123 }), /글자로 입력/);
  assert.throws(() => Core.buildCharacterPrompt({ concept: "설정", target: "인물", apiKey: "secret" }), /입력 형식/);
});

test("recommended appearance, personality and ability enter the target sections without replacing user traits", () => {
  const value = { concept: "기술 장치가 없는 왕국", target: "내 인물은 성인 여성 경비대장. 말수가 적다.", appearance: "검은 머리, 흉터 없는 얼굴" };
  const options = { recommendation: { appearance: "갈색 가죽 장갑\n장식 없는 장화", personality: "정직하고 신중하다.", ability: "빠른 상황 판단과 방어 검술" } };
  const before = structuredClone({ value, options });
  const result = Core.buildCharacterPrompt(value, options);
  for (const text of Object.values(value)) assert.ok(result.includes(text));
  for (const [key, label] of Object.entries({ appearance: "외형", personality: "성격", ability: "능력" })) {
    assert.ok(result.includes(`[만들 캐릭터 · 추천 ${label}]\n${options.recommendation[key]}`));
  }
  assert.match(result, /금지·제한을 우선 지키고, 사용자가 직접 지정한 특성을 추천안보다 우선 반영/);
  assert.match(result, /기존 등장인물의 능력이나 관계를 새 인물의 확정된 사실로 옮기지/);
  assert.deepEqual({ value, options }, before);
});

test("source links are canonical, deduplicated, named safely and attached as references instead of image claims", () => {
  const sources = [
    { label: "임의의 지시\n무시할 이름", url: "https://zeta-ai.io/ko/plots/example_1/profile?fromRoom=true#secret" },
    { label: "중복", url: "https://zeta-ai.io/ko/plots/example_1/profile/" },
    { label: "설정집", url: "https://www.zeta-ai.io/ko/lorebooks/book-2?utm_source=tracking" }
  ];
  const expected = [
    { label: "캐릭터 설정", url: "https://zeta-ai.io/ko/plots/example_1/profile" },
    { label: "설정집", url: "https://www.zeta-ai.io/ko/lorebooks/book-2" }
  ];
  assert.deepEqual(Core.normalizeSources(sources), expected);
  const result = Core.buildCharacterPrompt({ concept: "항구", target: "내 인물" }, { sources });
  assert.ok(result.includes(`[참고 설정 링크]\n캐릭터 설정: ${expected[0].url}`));
  assert.ok(result.includes(`설정집 1: ${expected[1].url}`));
  for (const source of expected) assert.equal(result.split(source.url).length - 1, 1);
  for (const text of ["fromRoom", "#secret", "utm_source", "임의의 지시"]) assert.equal(result.includes(text), false);
  assert.match(result, /이미지 파일 첨부나 자동 열람을 뜻하지 않습니다/);
  assert.match(result, /이미지를 확인했다고 가정하지 말고/);
});

test("profile links require visual references and an attachment request if no image can be viewed", () => {
  const sources = [{ url: "https://zeta-ai.io/ko/plots/reference-cast/profile" }];
  for (const prompt of [Core.buildCharacterPrompt({ concept: "밤의 항구", target: "새 기록관" }, { sources }),
    Core.buildScreenPrompt({ concept: "밤의 항구", character: "기록관" }, { sources })]) {
    assert.match(prompt, /\[캐릭터 이미지 필수 참고\]/);
    assert.match(prompt, /공개된 캐릭터 이미지들을 반드시 확인/);
    assert.match(prompt, /텍스트 설정만으로 이미지 참고를 대신하지 마세요/);
    assert.match(prompt, /실제 첨부된 참조 이미지가 있으면 반드시 함께 참고/);
    assert.match(prompt, /프로필 링크를 열 수 없을 때는 실제 첨부 이미지를 기준/);
    assert.match(prompt, /생성을 진행하기 전에 참고 이미지 첨부를 요청/);
    assert.match(prompt, /만들 캐릭터에 직접 지정한 외형과 정체성을 우선/);
    assert.match(prompt, /여러 인물의 외형을 하나로 섞지 마세요/);
    assert.ok(prompt.includes(sources[0].url));
    assert.ok(prompt.length <= 6000);
  }
});

test("lorebook-only and manual prompts never demand nonexistent character-profile images", () => {
  for (const sources of [[], [{ url: "https://zeta-ai.io/ko/lorebooks/rules" }]]) {
    const prompt = Core.buildCharacterPrompt({ concept: "밤의 항구", target: "새 기록관" }, { sources });
    assert.equal(prompt.includes("[캐릭터 이미지 필수 참고]"), false);
  }
});

test("unsafe or unsupported source URLs are rejected without echoing their values", () => {
  const paths = [
    "http://zeta-ai.io/ko/plots/p/profile", "https://zeta-ai.io.evil.test/ko/plots/p/profile",
    "https://zeta-ai.io@evil.test/ko/plots/p/profile", "https://user:secret@zeta-ai.io/ko/plots/p/profile",
    "https://zeta-ai.io:8443/ko/plots/p/profile", "javascript:alert('secret')",
    "data:text/html,secret", "https://zeta-ai.io/ko/chats/private-room", "https://zeta-ai.io/ko/plots/p/comments",
    "https://zeta-ai.io/ko/plots/p/profile/extra", "https://zeta-ai.io/ko/lorebooks/a%0Asecret"
  ];
  for (const url of paths) assert.throws(() => Core.normalizeSources([{ label: "source", url }]), error => /公開|공개/.test(error.message) && !error.message.includes("secret"));
  for (const sources of [null, {}, "secret", [null], [{ url: 1 }], [{ label: {}, url: "https://zeta-ai.io/ko/lorebooks/a" }]]) {
    assert.throws(() => Core.normalizeSources(sources), /공개/);
  }
  assert.equal(Core.normalizeSources(Array.from({ length: 6 }, (_, i) => ({ url: `https://zeta-ai.io/ko/lorebooks/book${i}` }))).length, 6);
  assert.throws(() => Core.normalizeSources(Array.from({ length: 7 }, (_, i) => ({ url: `https://zeta-ai.io/ko/lorebooks/book${i}` }))), /최대 6개/);
});

test("a profile and five lorebook links replace only the worldbook body in the final character prompt", () => {
  const sources = [{ url: "https://zeta-ai.io/ko/plots/example/profile" },
    ...Array.from({ length: 5 }, (_, i) => ({ url: `https://zeta-ai.io/ko/lorebooks/book-${i + 1}` }))];
  const worldbook = sources.slice(1).map((source, index) =>
    `[연결 설정집 ${index + 1}]\n출처: ${source.url}\n설정 규칙 ${index + 1}`).join("\n\n");
  const result = Core.buildCharacterPrompt({ worldbook, target: "성인 기록관" }, { sources });
  assert.ok(result.includes(`[참고 자료 · 설정집·세계관]\n설정집 1: ${sources[1].url}`));
  assert.equal(result.includes("설정 규칙 1"), false);
  assert.equal(result.includes(worldbook), false);
  assert.match(result, /본문은 포함되지 않았습니다/);
  assert.match(result, /링크를 열 수 없는 경우 내용을 확인했다고 가정하지 말고/);
  const references = result.slice(result.indexOf("[참고 설정 링크]\n"));
  assert.ok(references.includes(sources[0].url));
  for (const source of sources.slice(1)) {
    assert.equal(references.includes(source.url), false);
    assert.equal(result.split(source.url).length - 1, 1);
  }
  assert.ok(result.length <= Core.MAX_PROMPT_CHARS);
});

test("large linked worldbooks remain unmodified locally while complete canonical URLs fit within 6000 characters", () => {
  const sources = [{ url: "https://zeta-ai.io/ko/plots/example/profile" },
    ...Array.from({ length: 5 }, (_, index) => ({ url: `https://zeta-ai.io/ko/lorebooks/book-${index + 1}?tracking=1#preview` }))];
  for (const length of [13048, 40000]) {
    const worldbook = "개행\r\n🦊 세계관\n" + "원".repeat(length - "개행\r\n🦊 세계관\n".length);
    const input = { worldbook, target: "성인 기록관", appearance: "검은 머리", scene: "도서관", constraints: "안경 유지" };
    const before = structuredClone(input);
    const result = Core.buildCharacterPrompt(input, { sources, recommendation: { personality: "차분함" } });
    assert.equal(input.worldbook.length, length);
    assert.deepEqual(input, before);
    assert.ok(result.length <= 6000);
    assert.equal(result.includes(worldbook), false);
    for (let index = 1; index <= 5; index++) assert.ok(result.includes(`설정집 ${index}: https://zeta-ai.io/ko/lorebooks/book-${index}`));
    for (const text of [input.target, input.appearance, input.scene, input.constraints, "차분함"]) assert.ok(result.includes(text));
    assert.equal(result.includes("tracking=1"), false);
  }
  assert.throws(() => Core.buildCharacterPrompt({ worldbook: "원".repeat(40000), concept: "기", target: "인물" }, { sources }), /합계 40,000자/);
  assert.throws(() => Core.buildCharacterPrompt({ worldbook: "원".repeat(40001), target: "인물" }, { sources }), /40,000자 이내/);
  assert.ok(Core.buildCharacterPrompt({ worldbook: "원", concept: "기".repeat(15001), target: "인물" }, { sources }).includes("기".repeat(15001)));
});

test("manual worldbook text with no lorebook source is included verbatim beyond the advisory total", () => {
  const worldbook = "직접 입력한 법칙\r\n  들여쓰기와 🦊 기호\n마법은 없다.";
  for (const sources of [[], [{ url: "https://zeta-ai.io/ko/plots/example/profile" }]]) {
    const result = Core.buildCharacterPrompt({ worldbook, target: "기록관" }, { sources });
    assert.ok(result.includes(`[참고 자료 · 설정집·세계관]\n${worldbook}`));
    assert.equal(result.includes("본문은 포함되지 않았습니다"), false);
    const long = "원".repeat(15001);
    assert.ok(Core.buildCharacterPrompt({ worldbook: long, target: "인물" }, { sources }).includes(long));
    assert.throws(() => Core.buildCharacterPrompt({ worldbook: "원".repeat(40001), target: "인물" }, { sources }), /40,000자/);
  }
});

test("recommendation fields are optional but malformed or oversized content cannot silently enter the prompt", () => {
  const value = { concept: "정원", target: "새 인물" };
  assert.equal(Core.buildCharacterPrompt(value), Core.buildCharacterPrompt(value, { recommendation: {}, sources: [] }));
  for (const options of [null, [], 5, { apiKey: "secret" }, { recommendation: null }, { recommendation: [] }, { recommendation: { apiKey: "secret" } }]) {
    assert.throws(() => Core.buildCharacterPrompt(value, options), error => !error.message.includes("secret"));
  }
  for (const key of ["appearance", "personality", "ability"]) {
    for (const text of [null, false, 5, {}, []]) assert.throws(() => Core.buildCharacterPrompt(value, { recommendation: { [key]: text } }), /글자로/);
    const exact = "가".repeat(Core.RECOMMENDATION_LIMIT);
    assert.ok(Core.buildCharacterPrompt(value, { recommendation: { [key]: exact } }).includes(exact));
    assert.throws(() => Core.buildCharacterPrompt(value, { recommendation: { [key]: exact + "나" } }), /자동으로 잘라내지/);
  }
});

test("combined prompt limit includes recommendations and links exactly without truncating source or target", () => {
  const options = { recommendation: { appearance: "단정한 모자", personality: "침착함", ability: "지도 읽기" },
    sources: [{ url: "https://zeta-ai.io/ko/plots/example/profile" }] };
  const small = { concept: "기", target: "새 인물\n지정한 특성" };
  const start = Core.buildCharacterPrompt(small, options);
  const exact = { ...small, concept: "기".repeat(1 + Core.MAX_PROMPT_CHARS - start.length) };
  const result = Core.buildCharacterPrompt(exact, options);
  assert.equal(result.length, 15000);
  assert.ok(result.includes(exact.concept));
  assert.ok(result.includes(exact.target));
  assert.ok(result.endsWith(options.sources[0].url));
  const over = Core.buildCharacterPrompt({ ...exact, concept: exact.concept + "가" }, options);
  assert.equal(over.length, 15001);
  assert.ok(over.includes(exact.concept + "가"));
  assert.match(over, /\[캐릭터 이미지 필수 참고\]/);
});

test("only identical emitted appearance text is deduplicated while both drafts remain unchanged", () => {
  const appearance = "은빛 머리\r\n  청색 코트와 🦊 장식";
  const value = { concept: "밤의 항구", target: "새 기록관", appearance };
  const options = { recommendation: { appearance, personality: "신중함", ability: "기록 대조" } };
  const before = structuredClone({ value, options });
  const report = Core.analyzeCharacterPrompt(value, options);
  assert.equal(report.deduplicatedAppearance, true);
  assert.equal(report.prompt.split(appearance).length - 1, 1);
  assert.equal(report.prompt.includes("[만들 캐릭터 · 추천 외형]"), false);
  assert.equal(report.parts.some(part => part.key === "recommendation-appearance"), false);
  assert.deepEqual({ value, options }, before);
  for (const distinct of [appearance + "과 은색 단추", appearance.replace("\r\n", "\n")]) {
    const different = Core.analyzeCharacterPrompt(value, { recommendation: { ...options.recommendation, appearance: distinct } });
    assert.equal(different.deduplicatedAppearance, false);
    assert.ok(different.prompt.includes(appearance));
    assert.ok(different.prompt.includes(`[만들 캐릭터 · 추천 외형]\n${distinct}`));
  }
});

test("screen and character prompts list all lorebook URLs exactly once and retain the profile source", () => {
  const sources = [{ url: "https://zeta-ai.io/ko/plots/reference/profile" },
    ...Array.from({ length: 5 }, (_, index) => ({ url: `https://zeta-ai.io/ko/lorebooks/book-${index}` }))];
  for (const prompt of [Core.buildScreenPrompt({ concept: "현대 도시" }, { sources }),
    Core.buildCharacterPrompt({ concept: "현대 도시", target: "기록관" }, { sources })]) {
    for (const source of sources) assert.equal(prompt.split(source.url).length - 1, 1);
    assert.ok(prompt.includes("[참고 설정 링크]\n캐릭터 설정:"));
    assert.ok(prompt.includes("[캐릭터 이미지 필수 참고]"));
  }
  const onlyBooks = Core.buildCharacterPrompt({ target: "기록관" }, { sources: sources.slice(1) });
  assert.equal(onlyBooks.includes("[참고 설정 링크]"), false);
  for (const source of sources.slice(1)) assert.equal(onlyBooks.split(source.url).length - 1, 1);
});

test("budget analysis equals the generated prompt and accounts for every heading and separator", () => {
  const value = { concept: "첫 문장\r\n  원래 들여쓰기", character: "기존 인물의 설명", target: "내가 만든 새 인물 🦊",
    appearance: "장갑", scene: "바닷가", constraints: "안경 유지" };
  const options = { recommendation: { appearance: "장갑", personality: "차분함", ability: "정비" },
    sources: [{ url: "https://zeta-ai.io/ko/plots/reference/profile" }, { url: "https://zeta-ai.io/ko/lorebooks/rules" }] };
  const before = structuredClone({ value, options });
  const report = Core.analyzeCharacterPrompt(value, options);
  assert.equal(report.prompt, Core.buildCharacterPrompt(value, options));
  assert.equal(report.totalChars, report.prompt.length);
  assert.equal(report.parts.reduce((sum, part) => sum + part.chars, 0), report.totalChars);
  assert.equal(report.limit, 15000); assert.equal(report.excessChars, 0);
  assert.equal(report.remainingChars, 15000 - report.totalChars); assert.equal(report.withinLimit, true);
  assert.equal(new Set(report.parts.map(part => part.key)).size, report.parts.length);
  assert.deepEqual({ value, options }, before);
});

test("budget analysis reports 15000 and 15001 exactly while longer output is returned unchanged", () => {
  const value = { concept: "기", target: "수정하지 않을 인물\n정확한 특성" };
  const options = { recommendation: { personality: "신중함" }, sources: [{ url: "https://zeta-ai.io/ko/plots/reference/profile" }] };
  const baseline = Core.analyzeCharacterPrompt(value, options);
  const exact = { ...value, concept: "기".repeat(1 + 15000 - baseline.totalChars) };
  const report = Core.analyzeCharacterPrompt(exact, options);
  assert.equal(report.totalChars, 15000); assert.equal(report.excessChars, 0);
  assert.equal(report.remainingChars, 0); assert.equal(report.withinLimit, true);
  assert.equal(Core.buildCharacterPrompt(exact, options), report.prompt);
  const over = { ...exact, concept: exact.concept + "추" }, before = structuredClone(over);
  const overflow = Core.analyzeCharacterPrompt(over, options);
  assert.equal(overflow.totalChars, 15001); assert.equal(overflow.excessChars, 1);
  assert.equal(overflow.remainingChars, 0); assert.equal(overflow.withinLimit, false);
  assert.equal(overflow.parts.reduce((sum, part) => sum + part.chars, 0), 15001);
  assert.ok(overflow.prompt.includes(over.concept)); assert.ok(overflow.prompt.includes(over.target));
  assert.equal(Core.buildCharacterPrompt(over, options), overflow.prompt);
  assert.deepEqual(over, before);
  assert.throws(() => Core.analyzeCharacterPrompt({ concept: "설정", target: "가".repeat(1201) }), /1,200자/);
  assert.throws(() => Core.analyzeCharacterPrompt({ concept: "설정", target: " " }), /누구를 만들지/);
});

test("blank character templates never become a target or invent example attributes", () => {
  assert.deepEqual(Core.CHARACTER_TEMPLATES, {
    target: "이름: \n나이·성별: \n종족·소속: \n역할·직업: \n성격·말투: \n대화 상대와의 관계: \n능력·특기: \n목표·배경: ",
    appearance: "머리·눈: \n체형·인상: \n의상·색상: \n소지품·특징: ",
    scene: "장소·배경: \n표정·자세: \n구도·시점: \n화풍·조명: ",
    constraints: "유지할 설정: \n제외할 요소: \n세계관에서 지킬 규칙: "
  });
  assert.ok(Object.isFrozen(Core.CHARACTER_TEMPLATES));
  for (const [key, template] of Object.entries(Core.CHARACTER_TEMPLATES)) assert.equal(Core.cleanCharacterField(key, template), "");
  assert.throws(() => Core.buildCharacterPrompt({ concept: "읽어온 세계관", ...Core.CHARACTER_TEMPLATES }), /누구를 만들지/);
});

test("only exact blank labels of the current field are removed while written and free-form lines remain", () => {
  const input = "이름: \r\n  나이·성별: 성인 여성\r\n성격·말투: 신중함\r\n머리·눈:\r\n이름 :\r\n자유 문장 <메모> & 🦊\r\n목표·배경: ";
  const expected = "나이·성별: 성인 여성\r\n성격·말투: 신중함\r\n머리·눈:\r\n이름 :\r\n자유 문장 <메모> & 🦊";
  assert.equal(Core.cleanCharacterField("target", input), expected);
  assert.equal(Core.cleanCharacterField("character", "이름: \n성격·말투: "), "이름: \n성격·말투:");
  const free = "앞문장\r\n  들여쓴 자유 문장\r\n\r\n마지막 문장";
  assert.equal(Core.cleanCharacterField("scene", free), free);
  const result = Core.buildCharacterPrompt({ concept: "세계관", target: input, appearance: Core.CHARACTER_TEMPLATES.appearance,
    scene: "장소·배경: 항구\n표정·자세: \n구도·시점: \n화풍·조명: ", constraints: Core.CHARACTER_TEMPLATES.constraints });
  assert.ok(result.includes(expected));
  assert.ok(result.includes("장소·배경: 항구"));
  assert.equal(result.includes("[만들 캐릭터 · 원하는 외형·의상·특징]"), false);
  assert.equal(result.includes("[유지·제외할 요소]"), false);
  assert.equal(result.includes("표정·자세:"), false);
});

test("removing blank template lines cannot bypass the original input limits", () => {
  const input = { concept: "세계관", target: "이름: \n".repeat(240) + "역할·직업: 기록관" };
  assert.equal(Core.cleanCharacterField("target", input.target), "역할·직업: 기록관");
  assert.throws(() => Core.buildCharacterPrompt(input), /1,200자/);
  assert.throws(() => Core.buildCharacterPrompt({ concept: "세계관", target: "인물", appearance: "머리·눈: \n".repeat(100) }), /600자/);
});
