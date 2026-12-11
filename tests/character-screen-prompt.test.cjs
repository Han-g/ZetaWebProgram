"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createService } = require("../extension/src/character-screen-prompt.js");
const PromptCore = require("../extension/src/character-prompt-core.js");
const profileUrl = "https://zeta-ai.io/ko/plots/example/profile";
const loreUrl = "https://zeta-ai.io/ko/lorebooks/world";
function fixture(overrides = {}) {
  const state = { identity: profileUrl, calls: [], snapshot: { kind: "profile", sourceUrl: profileUrl,
    fields: { concept: "바다 위의 도시", character: "루아: 은빛 눈\n도윤: 검은 눈", worldbook: "" },
    lorebookUrls: [loreUrl], warnings: [] } };
  const service = createService({ getIdentity: () => state.identity,
    readCurrent: () => structuredClone(state.snapshot), readLorebook: async url => {
      state.calls.push(url);
      if (overrides.readLorebook) return overrides.readLorebook(url, state);
      return { sourceUrl: url, fields: { worldbook: "초능력은 없고 항해술이 발달했다." }, warnings: [] };
    } });
  return { state, service };
}

test("episode-only collection keeps all source text and treats optional absent references normally", async () => {
  const { state, service } = fixture();
  state.snapshot.fields = { episode: "야간 도서관\n문서를 든 방문자가 사서와 만난다.", concept: "", character: "", worldbook: "" };
  state.snapshot.lorebookUrls = [];
  const result = await service.collect();
  assert.deepEqual(result.fields, { ...state.snapshot.fields, recommendedProfile: "" });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.sources, [{ label: "캐릭터 프로필", url: profileUrl }]);
  state.snapshot.fields.episode += "\n다른 시작 상황";
  assert.equal(service.isCurrent(result), false);
});
test("screen prompt keeps character text and lorebook links without reading or retaining any book body", async () => {
  const { state, service } = fixture();
  const result = await service.read();
  assert.deepEqual(state.calls, []);
  for (const key of ["concept", "character"]) assert.ok(result.prompt.includes(result.fields[key]));
  assert.equal(result.prompt.includes(result.fields.worldbook), false);
  assert.ok(result.prompt.includes(loreUrl));
  assert.match(result.prompt, /본문은 포함되지 않았습니다/);
  assert.deepEqual(result.sources.map(item => item.url), [profileUrl, loreUrl]);
  assert.equal(result.fields.worldbook, `설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.\n설정집 1: ${loreUrl}`);
  assert.match(result.warnings.join("\n"), /본문은 읽지 않았습니다/);
  assert.match(result.warnings.join("\n"), /접근 가능 여부는 확인하지 않았습니다/);
  assert.equal(JSON.stringify(result).includes("항해술이 발달"), false);
  assert.equal(service.isCurrent(result), true);
});

test("screen prompt replaces a large linked body with all five URLs but keeps manual unlinked text", () => {
  const worldbook = "읽어온 설정집의 본문" + "원".repeat(13048);
  const sources = Array.from({ length: 5 }, (_, index) => ({ url: loreUrl + (index + 1) }));
  const result = PromptCore.buildScreenPrompt({ worldbook }, { sources });
  assert.ok(result.length <= 6000);
  assert.equal(result.includes(worldbook), false);
  for (const source of sources) assert.ok(result.includes(source.url));
  const manual = "직접 입력한 내용\r\n줄바꿈 유지";
  assert.ok(PromptCore.buildScreenPrompt({ worldbook: manual }).includes(manual));
  assert.ok(PromptCore.buildScreenPrompt({ worldbook }).includes(worldbook));
  assert.throws(() => PromptCore.buildScreenPrompt({ worldbook }, { sources: [{ url: "https://example.com/lorebooks/a" }] }), /공개/);
});
test("missing optional categories are normal while an unread episode is actionable", async () => {
  const { state, service } = fixture();
  state.snapshot.fields.character = "";
  state.snapshot.lorebookUrls = [];
  const result = await service.read();
  assert.equal(state.calls.length, 0);
  assert.equal(result.fields.worldbook, "");
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /에피소드 본문을 읽지 못/);
  assert.equal(result.fields.character, "");
});
test("unreachable linked books do not block a link-only import or claim their content was verified", async () => {
  const { service } = fixture({ readLorebook: async () => { throw new Error("설정집 접근 실패"); } });
  const result = await service.read();
  assert.ok(result.fields.worldbook.includes(loreUrl));
  assert.match(result.warnings.join("\n"), /접근 가능 여부는 확인하지 않았습니다/);
});
test("changed page or edited visible settings invalidates pending and completed output", async () => {
  for (const mutate of [state => { state.identity = profileUrl + "?changed=1"; }, state => { state.snapshot.fields.character = "다른 인물"; }]) {
    const { state, service } = fixture();
    const pending = service.read();
    mutate(state);
    await assert.rejects(pending, /페이지나 설정 내용이 바뀌었습니다/);
  }
  const { state, service } = fixture();
  const result = await service.read();
  state.snapshot.fields.character += "\n새 설정";
  assert.equal(service.isCurrent(result), false);
  assert.equal(service.isCurrent({ ...result }), false);
});
test("too many or deceptive links and unsupported chat pages cannot be copied", async () => {
  const a = fixture(); a.state.snapshot.lorebookUrls.push(...[2, 3, 4, 5, 6].map(index => loreUrl + index));
  await assert.rejects(a.service.read(), /5개를 초과/);
  assert.equal(a.state.calls.length, 0);
  for (const invalid of ["https://other.zeta-ai.io/ko/lorebooks/world", profileUrl,
    "https://zeta-ai.io.evil.test/ko/lorebooks/world", "https://name@zeta-ai.io/ko/lorebooks/world"]) {
    const b = fixture(); b.state.snapshot.lorebookUrls.push(invalid);
    await assert.rejects(b.service.read(), /설정집|공개/);
    assert.equal(b.state.calls.length, 0);
  }
  const c = fixture(); c.state.snapshot.kind = "unsupported";
  await assert.rejects(c.service.read(), error => {
    assert.match(error.message, /공개 프로필/);
    assert.match(error.message, /채팅방에서는/);
    assert.equal(/펼친|새로고침/.test(error.message), false);
    return true;
  });
  assert.equal(c.state.calls.length, 0);
});
test("screen prompt preserves complete source sections beyond the advisory total", () => {
  const text = "캐".repeat(1600);
  assert.throws(() => PromptCore.buildPrompt({ character: text }), /1,400/);
  assert.ok(PromptCore.buildScreenPrompt({ character: text }).includes(text));
  const source = { character: "캐".repeat(16000), concept: "설".repeat(500) };
  const prompt = PromptCore.buildScreenPrompt(source);
  assert.ok(prompt.length > 15000);
  assert.ok(prompt.includes(source.character));
  assert.ok(prompt.includes(source.concept));
  assert.throws(() => PromptCore.buildScreenPrompt({ character: "캐".repeat(40000), concept: "설" }), /40,000/);
  assert.throws(() => PromptCore.buildScreenPrompt({ character: "캐", appearance: "외".repeat(6001) }), /6,000/);
});
test("collect transfers long reference material without creating a prompt before the target is entered", async () => {
  const { state, service } = fixture();
  state.snapshot.fields.character = "설".repeat(7000);
  const result = await service.collect();
  assert.equal(result.fields.character.length, 7000);
  assert.equal(Object.hasOwn(result, "prompt"), false);
  assert.equal(service.isCurrent(result), true);
});
test("duplicate collections are blocked while handing off and the lock is released after errors", async () => {
  const { state, service } = fixture();
  const first = service.read();
  await assert.rejects(service.read(), /읽는 중/);
  await first;
  state.snapshot.lorebookUrls = [profileUrl];
  await assert.rejects(service.read(), /설정집/);
  state.snapshot.lorebookUrls = [loreUrl];
  assert.ok((await service.read()).prompt);
});

test("collect transfers one or many profile image candidates and invalidates changed images", async () => {
  const { state, service } = fixture();
  const images = ["cover", "luna"].map(name => ({ url: `https://image.zeta-ai.io/profile-image/example/${name}.webp`, sourceUrl: profileUrl, label: name }));
  state.snapshot.profileImage = images[0]; state.snapshot.profileImages = images;
  const collected = await service.collect();
  assert.deepEqual(collected.profileImage, images[0]); assert.deepEqual(collected.profileImages, images);
  assert.notEqual(collected.profileImages, images);
  assert.equal(service.isCurrent(collected), true);
  state.snapshot.profileImages[1] = { ...images[1], url: images[1].url + "?changed=1" };
  assert.equal(service.isCurrent(collected), false);
  const changedDuringRead = fixture();
  changedDuringRead.state.snapshot.profileImage = images[0];
  const pending = changedDuringRead.service.collect();
  changedDuringRead.state.snapshot.profileImage = { ...images[0], url: images[0].url + "?changed=1" };
  await assert.rejects(pending, /페이지나 설정 내용이 바뀌었습니다/);
  const legacy = fixture(); assert.equal((await legacy.service.collect()).profileImage, undefined);
});

for (const count of [4, 5]) test(`collect retains every one of ${count} canonical lorebook links without fetching their bodies`, async () => {
  const { state, service } = fixture({ readLorebook: async url => {
    throw new Error(`Should not read ${url}`);
  } });
  state.snapshot.lorebookUrls = Array.from({ length: count }, (_, index) => loreUrl + (index + 1));
  const expectedLinks = [...state.snapshot.lorebookUrls];
  state.snapshot.lorebookUrls.push(expectedLinks[0] + "/?tracking=1#details");
  const result = await service.collect();
  assert.deepEqual(state.calls, []);
  assert.deepEqual(result.sources.map(source => source.url), [profileUrl, ...expectedLinks]);
  for (const url of expectedLinks) assert.ok(result.fields.worldbook.includes(url));
  assert.ok(result.fields.worldbook.includes(`설정집 ${count}:`));
});

test("direct lorebook import retains its URL even if an older reader supplies an oversized body", async () => {
  const { state, service } = fixture();
  state.identity = loreUrl;
  state.snapshot = { kind: "lorebook", sourceUrl: loreUrl, fields: { concept: "", character: "", worldbook: "밤에는 등불을 켠다." }, lorebookUrls: [], warnings: [] };
  const result = await service.collect();
  assert.equal(result.fields.worldbook, `설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.\n설정집 1: ${loreUrl}`);
  assert.deepEqual(result.sources, [{ label: "설정집", url: loreUrl }]);
  assert.equal(state.calls.length, 0);
  state.snapshot.fields.worldbook = "가".repeat(200001);
  assert.equal((await service.collect()).fields.worldbook, result.fields.worldbook);
});

test("five 8500-character books no longer fail the 40000-character combined source limit", async () => {
  const { state, service } = fixture({ readLorebook: async url => {
    return { sourceUrl: url, fields: { worldbook: "가".repeat(8500) } };
  } });
  state.snapshot.fields.concept = "컨".repeat(200);
  state.snapshot.fields.character = "캐".repeat(300);
  state.snapshot.lorebookUrls = Array.from({ length: 5 }, (_, index) => loreUrl + (index + 1));
  const result = await service.collect();
  assert.equal(result.sources.length, 6);
  assert.equal(state.calls.length, 0);
  assert.ok(result.fields.worldbook.length < 1000);
  assert.equal(result.fields.concept.length + result.fields.character.length, 500);
  for (const url of state.snapshot.lorebookUrls) assert.ok(result.fields.worldbook.includes(url));
});

test("profile text limits remain enforced without truncating the introduction or character settings", async () => {
  const { state, service } = fixture();
  state.snapshot.fields.concept = "가".repeat(20000);
  state.snapshot.fields.character = "나".repeat(20001);
  await assert.rejects(service.collect(), /프로필 소개.*40,000자/);
  assert.equal(state.snapshot.fields.character.length, 20001);
  assert.equal(state.calls.length, 0);
});

test("all recommended player profiles travel separately from cast and invalidate changed source content", async () => {
  const { state, service } = fixture();
  const profiles = "[추천 대화 프로필 1]\n이름: 방문자\n설명: 처음 도시를 방문한 항해사.\n\n[추천 대화 프로필 2]\n이름: 기록관\n설명: 도시를 떠나지 않은 사서.";
  state.snapshot.fields.episode = "항구에 새로운 배가 들어온다.";
  state.snapshot.fields.recommendedProfile = profiles;
  const result = await service.collect();
  assert.equal(result.fields.recommendedProfile, profiles);
  assert.equal(result.fields.character, state.snapshot.fields.character);
  assert.equal(result.fields.character.includes("항해사"), false);
  assert.equal(service.isCurrent(result), true);
  assert.deepEqual(state.calls, []);
  state.snapshot.fields.recommendedProfile += "\n선택지별 배경이 다르다.";
  assert.equal(service.isCurrent(result), false);
  const pending = service.collect();
  state.snapshot.fields.recommendedProfile = "다른 플롯의 프로필";
  await assert.rejects(pending, /페이지나 설정 내용이 바뀌었습니다/);
});

test("recommended player profiles count toward the whole source limit without clipping or selective omission", async () => {
  const { state, service } = fixture();
  state.snapshot.lorebookUrls = [];
  state.snapshot.fields = { episode: "가".repeat(20000), concept: "", character: "", worldbook: "", recommendedProfile: "나".repeat(20001) };
  await assert.rejects(service.collect(), /추천 대화 프로필.*40,000자/);
  assert.equal(state.snapshot.fields.recommendedProfile.length, 20001);
  const old = fixture();
  assert.equal((await old.service.collect()).fields.recommendedProfile, "");
  old.state.snapshot.kind = "lorebook";
  old.state.snapshot.sourceUrl = loreUrl;
  old.state.snapshot.fields.recommendedProfile = "다른 플롯의 추천 프로필";
  assert.equal((await old.service.collect()).fields.recommendedProfile, "");
});
