"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Store = require("../extension/src/character-context-store.js");
const source = () => ({ fields: { concept: " 원문\n 그대로 ", worldbook: "규칙", character: "등장인물" },
  sources: [{ url: "https://zeta-ai.io/ko/plots/12345678-1234-4123-8123-123456789abc/profile" }], warnings: ["본문 미수집"], createdAt: 1000 });
function storage(initial = {}) {
  const data = { ...initial };
  return { data, async get(key) { return { [key]: data[key] }; }, async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(key) { delete data[key]; } };
}
test("source-only storage preserves text and links, excludes arbitrary draft/key fields, and survives a new store", async () => {
  const area = storage({ unrelated: { pinned: true } }), first = Store.createStore({ storage: area, now: () => 2000 });
  const input = source(); input.apiKey = "private-key"; input.target = "new draft"; input.fields.target = "new draft";
  await first.save(input);
  const second = Store.createStore({ storage: area }), loaded = await second.load();
  assert.equal(loaded.context.fields.concept, input.fields.concept);
  assert.equal(loaded.savedAt, 2000);
  assert.deepEqual(Object.keys(loaded.context.fields), ["episode", "concept", "worldbook", "character", "recommendedProfile"]);
  assert.equal(loaded.context.fields.recommendedProfile, "");
  assert.equal(JSON.stringify(area.data).includes("private-key"), false);
  assert.equal(JSON.stringify(area.data).includes("new draft"), false);
  assert.equal(loaded.context.sources[0].url, input.sources[0].url);
  assert.deepEqual(area.data.unrelated, { pinned: true });
  await second.clear(); assert.equal(await first.load(), null); assert.deepEqual(area.data.unrelated, { pinned: true });
});
test("source-only cache keeps full books bound to links, then drops them for a different profile", async () => {
  const area = storage(), store = Store.createStore({ storage: area, now: () => 1000 });
  const input = source(), url = "https://zeta-ai.io/ko/lorebooks/current";
  const book = { url, title: "설정집", text: "임".repeat(49999) + "끝" };
  input.sources.push({ url }); input.lorebooks = [book];
  await store.save(input);
  const loaded = await Store.createStore({ storage: area }).load();
  assert.deepEqual(loaded.context.lorebooks, [book]);
  loaded.context.lorebooks[0].text = "외부 수정";
  for (const lorebooks of [null, {}, [book, book], [{ ...book, url: url + "-other" }], [{ ...book, text: book.text + "!" }]]) {
    assert.throws(() => store.save({ ...input, lorebooks }));
  }
  assert.deepEqual((await store.load()).context.lorebooks, [book]);
  await store.save({ ...source(), sources: [{ url: "https://zeta-ai.io/ko/plots/new/profile" }] });
  assert.equal((await store.load()).context.lorebooks, undefined);
  assert.ok(!JSON.stringify(area.data).includes(url));
});
test("oversized or malformed source snapshots reject instead of cutting content or restoring arbitrary URLs", async () => {
  const area = storage(), store = Store.createStore({ storage: area });
  assert.throws(() => store.save({ ...source(), fields: { concept: "가".repeat(40001), worldbook: "", character: "" } }));
  assert.throws(() => store.save({ ...source(), sources: [{ url: "https://attacker.invalid/private" }] }));
  assert.throws(() => store.save({ ...source(), profileImages: [{ url: "https://attacker.invalid/image.png", label: "image" }] }));
  area.data[Store.STORAGE_KEY] = { schemaVersion: 7, savedAt: 2000, context: source() };
  await assert.rejects(store.load());
  assert.equal(Object.keys(area.data).length, 1);
});
test("a queued clear wins over a pending save and removes only this source snapshot", async () => {
  const area = storage({ unrelated: "keep" });
  let release; const pending = new Promise(resolve => { release = resolve; });
  const set = area.set; area.set = async value => { await pending; return set(value); };
  const store = Store.createStore({ storage: area, now: () => 2000 });
  const save = store.save(source()), clear = store.clear(); release();
  await Promise.all([save, clear]); assert.equal(await store.load(), null); assert.equal(area.data.unrelated, "keep");
});

test("episode-only references persist and legacy source records gain a blank episode without mutation", async () => {
  const legacy = source(), stored = { schemaVersion: 1, savedAt: 2000, context: legacy };
  const area = storage({ [Store.STORAGE_KEY]: stored }), store = Store.createStore({ storage: area, now: () => 3000 });
  const migrated = await store.load();
  assert.equal(migrated.context.fields.episode, "");
  assert.equal(migrated.context.fields.recommendedProfile, "");
  assert.equal(migrated.context.fields.concept, legacy.fields.concept);
  assert.deepEqual(area.data[Store.STORAGE_KEY], stored);
  const fields = { episode: "도서관에서 발견한 문서\n도입 원문 보존", concept: "", worldbook: "", character: "" };
  await store.save({ ...source(), fields });
  assert.deepEqual((await store.load()).context.fields, { ...fields, recommendedProfile: "" });
  for (const episode of [null, 1, {}, []]) assert.throws(() => store.save({ fields: { ...fields, episode } }));
  assert.throws(() => store.save({ fields: { ...fields, episode: "가".repeat(40000), concept: "나" } }));
});

test("all recommended profiles round-trip as a distinct reference and count toward the source limit", async () => {
  const area = storage(), store = Store.createStore({ storage: area, now: () => 3000 });
  const recommendedProfile = "[추천 대화 프로필 1]\n이름: 학생\n설명: 전학생\n\n[추천 대화 프로필 2]\n이름: 교사\n설명: 지도 교사";
  const value = source(); value.fields.recommendedProfile = recommendedProfile;
  await store.save(value);
  const loaded = await store.load();
  assert.equal(loaded.context.fields.recommendedProfile, recommendedProfile);
  assert.equal(loaded.context.fields.character, value.fields.character);
  const saved = structuredClone(area.data);
  for (const invalid of [undefined, null, 7, {}, []]) {
    assert.throws(() => store.save({ ...value, fields: { ...value.fields, recommendedProfile: invalid } }));
  }
  assert.throws(() => store.save({ ...value, fields: { ...value.fields, recommendedProfile: "가".repeat(40000) } }));
  assert.deepEqual(area.data, saved);
});
