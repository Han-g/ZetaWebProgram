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
test("screen prompt keeps characters and the linked lorebook URL while preserving its body only in source fields", async () => {
  const { state, service } = fixture();
  const result = await service.read();
  assert.deepEqual(state.calls, [loreUrl]);
  for (const key of ["concept", "character"]) assert.ok(result.prompt.includes(result.fields[key]));
  assert.equal(result.prompt.includes(result.fields.worldbook), false);
  assert.ok(result.prompt.includes(loreUrl));
  assert.match(result.prompt, /본문은 포함되지 않았습니다/);
  assert.deepEqual(result.sources.map(item => item.url), [profileUrl, loreUrl]);
  assert.equal(result.fields.worldbook, `[연결 설정집 1]\n출처: ${loreUrl}\n초능력은 없고 항해술이 발달했다.`);
  assert.deepEqual(result.warnings, []);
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
  assert.throws(() => PromptCore.buildScreenPrompt({ worldbook }), /6,000/);
  assert.throws(() => PromptCore.buildScreenPrompt({ worldbook }, { sources: [{ url: "https://example.com/lorebooks/a" }] }), /공개/);
});
test("missing visible categories are reported instead of filled from conversations", async () => {
  const { state, service } = fixture();
  state.snapshot.fields.character = "";
  state.snapshot.lorebookUrls = [];
  const result = await service.read();
  assert.equal(state.calls.length, 0);
  assert.equal(result.fields.worldbook, "");
  assert.equal(result.warnings.length, 2);
  assert.ok(result.warnings.every(message => message.includes("미확인")));
});
test("failed linked lorebook cannot silently yield an apparently complete copy", async () => {
  const { service } = fixture({ readLorebook: async () => { throw new Error("설정집 접근 실패"); } });
  await assert.rejects(service.read(), /설정집 접근 실패/);
});
test("changed page or edited visible settings invalidates pending and completed output", async () => {
  for (const mutate of [state => { state.identity = profileUrl + "?changed=1"; }, state => { state.snapshot.fields.character = "다른 인물"; }]) {
    const { service } = fixture({ readLorebook: async (url, state) => {
      mutate(state); return { sourceUrl: url, fields: { worldbook: "세계관" }, warnings: [] };
    } });
    await assert.rejects(service.read(), /페이지나 설정 내용이 바뀌었습니다/);
  }
  const { state, service } = fixture();
  const result = await service.read();
  state.snapshot.fields.character += "\n새 설정";
  assert.equal(service.isCurrent(result), false);
  assert.equal(service.isCurrent({ ...result }), false);
});
test("too many links, mismatched lorebook and unsupported chat pages cannot be copied", async () => {
  const a = fixture(); a.state.snapshot.lorebookUrls.push(...[2, 3, 4, 5, 6].map(index => loreUrl + index));
  await assert.rejects(a.service.read(), /5개를 초과/);
  assert.equal(a.state.calls.length, 0);
  const b = fixture({ readLorebook: async () => ({ sourceUrl: loreUrl + "2", fields: { worldbook: "다른 설정" } }) });
  await assert.rejects(b.service.read(), /공개 본문/);
  const c = fixture(); c.state.snapshot.kind = "unsupported";
  await assert.rejects(c.service.read(), error => {
    assert.match(error.message, /공개 프로필/);
    assert.match(error.message, /채팅방에서는/);
    assert.equal(/펼친|새로고침/.test(error.message), false);
    return true;
  });
  assert.equal(c.state.calls.length, 0);
});
test("screen prompt accepts a longer complete section within 6000 chars but never truncates overflow", () => {
  const text = "캐".repeat(1600);
  assert.throws(() => PromptCore.buildPrompt({ character: text }), /1,400/);
  assert.ok(PromptCore.buildScreenPrompt({ character: text }).includes(text));
  assert.throws(() => PromptCore.buildScreenPrompt({ character: "캐".repeat(5800), concept: "설".repeat(500) }), /6,000/);
});
test("collect transfers long reference material without creating a prompt before the target is entered", async () => {
  const { state, service } = fixture();
  state.snapshot.fields.character = "설".repeat(7000);
  const result = await service.collect();
  assert.equal(result.fields.character.length, 7000);
  assert.equal(Object.hasOwn(result, "prompt"), false);
  assert.equal(service.isCurrent(result), true);
});
test("double clicks cannot create multiple concurrent lorebook collections, and errors release the lock", async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const { service } = fixture({ readLorebook: () => pending });
  const first = service.read();
  await assert.rejects(service.read(), /읽는 중/);
  finish({ sourceUrl: loreUrl, fields: { worldbook: "세계관" }, warnings: [] });
  await first;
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
  const changedDuringRead = fixture({ readLorebook: async (url, current) => {
    current.snapshot.profileImage = { ...images[0], url: images[0].url + "?changed=1" };
    return { sourceUrl: url, fields: { worldbook: "세계관" } };
  } });
  changedDuringRead.state.snapshot.profileImage = images[0];
  await assert.rejects(changedDuringRead.service.collect(), /페이지나 설정 내용이 바뀌었습니다/);
  const legacy = fixture(); assert.equal((await legacy.service.collect()).profileImage, undefined);
});

for (const count of [4, 5]) test(`collect reads ${count} lorebooks sequentially and keeps each source with its complete text`, async () => {
  let reading = false;
  const { state, service } = fixture({ readLorebook: async url => {
    assert.equal(reading, false); reading = true;
    await new Promise(resolve => setImmediate(resolve)); reading = false;
    return { sourceUrl: url, fields: { worldbook: `본문: ${url}` }, warnings: [] };
  } });
  state.snapshot.lorebookUrls = Array.from({ length: count }, (_, index) => loreUrl + (index + 1));
  const expectedLinks = [...state.snapshot.lorebookUrls];
  state.snapshot.lorebookUrls.push(expectedLinks[0]); // Duplicate cards do not consume another slot.
  const result = await service.collect();
  assert.deepEqual(state.calls, expectedLinks);
  assert.deepEqual(result.sources.map(source => source.url), [profileUrl, ...expectedLinks]);
  for (const url of state.calls) assert.ok(result.fields.worldbook.includes(`출처: ${url}\n본문: ${url}`));
  assert.ok(result.fields.worldbook.includes(`[연결 설정집 ${count}]`));
});

test("direct lorebook import includes its own source beside the complete text", async () => {
  const { state, service } = fixture();
  state.identity = loreUrl;
  state.snapshot = { kind: "lorebook", sourceUrl: loreUrl, fields: { concept: "", character: "", worldbook: "밤에는 등불을 켠다." }, lorebookUrls: [], warnings: [] };
  const result = await service.collect();
  assert.equal(result.fields.worldbook, `[설정집]\n출처: ${loreUrl}\n밤에는 등불을 켠다.`);
  assert.equal(state.calls.length, 0);
  state.snapshot.fields.worldbook = "가".repeat(40000);
  await assert.rejects(service.collect(), /합계 40,000자/);
});

test("a failed fifth lorebook never transfers only the first four books", async () => {
  const { state, service } = fixture({ readLorebook: async url => {
    if (url.endsWith("5")) throw new Error("다섯 번째 설정집 읽기 실패");
    return { sourceUrl: url, fields: { worldbook: "설정집 본문" } };
  } });
  state.snapshot.lorebookUrls = Array.from({ length: 5 }, (_, index) => loreUrl + (index + 1));
  await assert.rejects(service.collect(), /다섯 번째 설정집/);
  assert.equal(state.calls.length, 5);
});

test("a failed second lorebook or combined source overflow never returns partial settings", async () => {
  const failed = fixture({ readLorebook: async url => {
    if (url.endsWith("2")) throw new Error("두 번째 설정집 읽기 실패");
    return { sourceUrl: url, fields: { worldbook: "첫 번째 본문" } };
  } });
  failed.state.snapshot.lorebookUrls.push(loreUrl + "2", loreUrl + "3");
  await assert.rejects(failed.service.collect(), /두 번째 설정집/);
  assert.equal(failed.state.calls.length, 2);
  const long = fixture({ readLorebook: async url => ({ sourceUrl: url, fields: { worldbook: "가".repeat(22000) } }) });
  long.state.snapshot.lorebookUrls.push(loreUrl + "2");
  await assert.rejects(long.service.collect(), /합계 40,000자/);
});
