"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/character-import-service.js");
const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const profile = "https://zeta-ai.io/ko/plots/example/profile";
const lorebook = "https://zeta-ai.io/ko/lorebooks/world";
const siteSender = { id: extensionId, url: profile + "?fromRoom=true", frameId: 0, tab: { id: 7 } };
const popupSender = { id: extensionId, url: `chrome-extension://${extensionId}/popup.html`, frameId: 0 };
const context = () => ({ fields: { concept: "바다의 왕국", worldbook: "마법은 존재하지 않는다.", character: "루아: 은빛 눈\n도윤: 검은 눈" },
  sources: [{ label: "캐릭터 프로필", url: profile }, { label: "연결된 설정집", url: lorebook }], warnings: [] });
const profileImage = (index = 0) => ({ url: `https://image.zeta-ai.io/profile-image/example/character-${index}/image.webp?w=828&q=75&f=webp`,
  sourceUrl: profile, label: `캐릭터 ${index + 1} 이미지` });
const clone = value => structuredClone(value);

test("episode-only handoff preserves full episode and accepts old contexts without the new field", async () => {
  const f = fixture();
  const input = context();
  input.fields = { concept: "", worldbook: "", character: "", episode: "야간 도서관\n사서와 방문자가 금지 문서 앞에서 만난다." };
  input.sources = [{ label: "캐릭터 프로필", url: profile }];
  await f.open(input);
  assert.deepEqual((await f.take()).context.fields, input.fields);
  await f.open(context());
  assert.deepEqual((await f.take()).context.fields, { ...context().fields, episode: "" });
  for (const invalid of [null, 5, {}, "가".repeat(40001)]) {
    input.fields.episode = invalid;
    await assert.rejects(f.open(input), error => ["DATA", "LIMIT"].includes(error.code));
  }
});
function optionsSender(token, tabId = 100) {
  return { id: extensionId, url: `chrome-extension://${extensionId}/options.html#character-context=${token}`, frameId: 0, tab: { id: tabId } };
}
function fixture(overrides = {}) {
  let serial = 0;
  const state = { time: 1000000, currentUrl: siteSender.url, values: { untouchedApiKey: "secret-not-to-be-read" },
    created: [], sent: [], readKeys: [], writeKeys: [], tabQueries: [], getFailure: false, setFailure: false, createFailure: false };
  const chrome = {
    runtime: { id: extensionId, getURL: path => `chrome-extension://${extensionId}/${path}` },
    storage: { session: {
      async get(key) { state.readKeys.push(key); if (state.getFailure) throw new Error("private storage error"); return { [key]: clone(state.values[key]) }; },
      async set(values) { state.writeKeys.push(...Object.keys(values)); if (state.setFailure) throw new Error("private write error"); Object.assign(state.values, clone(values)); }
    }, local: { get() { throw new Error("Local storage must not be used"); }, set() { throw new Error("Local storage must not be used"); } } },
    tabs: {
      async query(query) { state.tabQueries.push(clone(query)); return [{ id: 7 }]; },
      async sendMessage(id, message, options) {
        state.sent.push({ id, message: clone(message), options: clone(options) });
        if (overrides.sendMessage) return overrides.sendMessage(id, message, options, state);
        return message.type === "ZETA_CHARACTER_SCREEN_CONTEXT"
          ? { ok: true, sourceUrl: state.currentUrl } : { ok: true, ...context() };
      },
      async create(value) {
        if (state.createFailure) throw new Error("private tab error");
        state.created.push(clone(value)); return { id: state.created.length + 99 };
      }
    }
  };
  const create = () => Core.createService({ chromeApi: chrome, now: () => state.time,
    randomUUID: () => `00000000-0000-4000-8000-${String(++serial).padStart(12, "0")}`,
    collectTimeoutMs: overrides.collectTimeoutMs ?? 1000, contextTimeoutMs: overrides.contextTimeoutMs ?? 1000 });
  const service = create();
  const token = index => new URL(state.created[index ?? state.created.length - 1].url).hash.split("=")[1];
  return { state, chrome, service, create, token,
    open: value => service.handle({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context: value ?? context() }, siteSender),
    take: value => service.handle({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token: value ?? token() }, optionsSender(value ?? token())) };
}
test("profile and all five lorebooks survive the one-time handoff; a seventh source is rejected", async () => {
  const { state, open, take } = fixture();
  const input = context();
  input.sources = [{ label: "캐릭터 프로필", url: profile }, ...Array.from({ length: 5 }, (_, index) => ({ label: `연결된 설정집 ${index + 1}`, url: `${lorebook}-${index + 1}` }))];
  input.fields.worldbook = input.sources.slice(1).map((source, index) => `[연결 설정집 ${index + 1}]\n출처: ${source.url}\n규칙 ${index + 1}`).join("\n\n");
  await open(input);
  const result = await take();
  assert.deepEqual(result.context.sources, input.sources);
  assert.equal(result.context.fields.worldbook, input.fields.worldbook);
  input.sources.push({ label: "초과 설정집", url: lorebook + "-6" });
  await assert.rejects(open(input), error => error.code === "DATA");
  assert.equal(state.created.length, 1);
});

test("panel and popup deliver five ordered full books separately from 40,000 source characters", async () => {
  const books = Array.from({ length: 5 }, (_, i) => ({ url: lorebook + "-" + i, title: "설정 " + i, text: "본문".repeat(24999) + "끝" + i }));
  const input = { ...context(), lorebooks: [...books].reverse() };
  input.sources = [input.sources[0], ...books.map(({ url }) => ({ label: "설정집", url }))];
  input.fields = { episode: "에".repeat(40000), character: "", concept: "", worldbook: "" };
  for (const popup of [false, true]) {
    const f = fixture({ sendMessage: async (_id, message) => message.type === "ZETA_CHARACTER_COLLECT"
      ? { ok: true, ...input } : { ok: true, sourceUrl: profile } });
    if (popup) await f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender);
    else await f.open(input);
    assert.ok(!decodeURIComponent(f.state.created[0].url).includes("본문"));
    const token = f.token();
    const delivered = await f.create().handle({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, optionsSender(token));
    assert.deepEqual(delivered.context.lorebooks, books);
    assert.equal(delivered.context.fields.episode, input.fields.episode);
    await assert.rejects(f.take(token), { code: "EXPIRED" });
  }
});

test("handoff rejects unrelated, repeated or malformed books and revalidates staged sources", async () => {
  const f = fixture();
  const book = { url: lorebook, title: "관계", text: "인물의 대화 조건" };
  for (const lorebooks of [undefined, null, {}, [book, book], [{ ...book, text: "가".repeat(50001) }],
    [{ ...book, url: profile }], [{ ...book, url: lorebook + "-other" }], [{ ...book, token: "private" }]]) {
    await assert.rejects(f.open({ ...context(), lorebooks }), { code: "DATA" });
  }
  assert.equal(f.state.readKeys.length, 0);
  await f.open({ ...context(), lorebooks: [book] });
  f.state.values[Core.STORAGE_KEY].entries[f.token()].context.lorebooks[0].url = lorebook + "-other";
  await assert.rejects(f.take(), { code: "STORAGE" });
});

test("public source settings move to a fresh options tab without putting source text in the URL or touching keys", async () => {
  const { state, open, take } = fixture();
  const input = context();
  assert.deepEqual(await open(input), { opened: true });
  input.fields.character = "changed after staging";
  assert.equal(state.created.length, 1);
  assert.equal(state.created[0].active, true);
  assert.match(state.created[0].url, /^chrome-extension:\/\/[^/]+\/options\.html#character-context=[\da-f-]+$/);
  assert.ok(!state.created[0].url.includes("왕국"));
  const result = await take();
  assert.deepEqual(result.context.fields, { ...context().fields, episode: "" });
  assert.equal(result.context.createdAt, state.time);
  assert.equal(result.context.prompt, undefined);
  assert.equal(result.context.target, undefined);
  assert.equal(state.values.untouchedApiKey, "secret-not-to-be-read");
  assert.ok(state.readKeys.every(key => key === Core.STORAGE_KEY));
  assert.ok(state.writeKeys.every(key => key === Core.STORAGE_KEY));
  await assert.rejects(take(), error => error.code === "EXPIRED");
});
test("the popup does not misreport a general collection failure as a missing episode", async () => {
  const f = fixture({ sendMessage: async (_id, message) => message.type === "ZETA_CHARACTER_COLLECT"
    ? { ok: false, error: "private response from page" } : { ok: true, sourceUrl: profile } });
  await assert.rejects(f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender), error => {
    const safe = Core.safeError(error);
    assert.equal(safe.code, "COLLECT");
    assert.match(safe.message, /제타 화면.*설정 불러오기/);
    assert.doesNotMatch(safe.message, /에피소드를 읽지 못했습니다|private response/);
    return true;
  });
  assert.deepEqual(f.state.created, []);
});

test("popup collection uses active-tab id and top-frame URL replies without tabs URL permission", async () => {
  const { service, state, take } = fixture();
  await service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender);
  assert.deepEqual(state.tabQueries, [{ active: true, currentWindow: true }]);
  assert.deepEqual(state.sent.map(call => call.message.type), ["ZETA_CHARACTER_SCREEN_CONTEXT", "ZETA_CHARACTER_COLLECT", "ZETA_CHARACTER_SCREEN_CONTEXT"]);
  assert.ok(state.sent.every(call => call.id === 7 && call.options.frameId === 0));
  assert.equal((await take()).context.fields.concept, "바다의 왕국");
});

test("all recommended player profiles survive handoff while legacy contexts and size checks remain intact", async () => {
  const f = fixture(), input = context();
  input.fields.recommendedProfile = "[추천 대화 프로필 1]\n이름: 전학생\n설명: 첫 입학\n\n[추천 대화 프로필 2]\n이름: 교사\n설명: 기숙사 지도";
  const before = clone(input);
  await f.open(input);
  assert.equal((await f.take()).context.fields.recommendedProfile, input.fields.recommendedProfile);
  assert.deepEqual(input, before);
  for (const recommendedProfile of [null, 3, {}, []]) {
    await assert.rejects(f.open({ ...input, fields: { ...input.fields, recommendedProfile } }), { code: "DATA" });
  }
  await assert.rejects(f.open({ ...input, fields: { ...input.fields, recommendedProfile: "원".repeat(40000) } }), { code: "LIMIT" });
  await f.open({ ...input, fields: { ...input.fields, recommendedProfile: "" } });
  assert.equal((await f.take()).context.fields.recommendedProfile, "");
});

test("popup room collection binds its resulting public plot and preserves all profile alternatives", async () => {
  const input = context(); input.fields.recommendedProfile = "1. 학생\n2. 교사\n3. 사서";
  const f = fixture({ sendMessage: async (tabId, message, options, state) => {
    assert.equal(tabId, 7); assert.equal(options.frameId, 0);
    if (message.type === "ZETA_CHARACTER_COLLECT") {
      state.currentUrl = profile + "?fromRoom=true";
      return { ok: true, ...input };
    }
    return { ok: true, sourceUrl: state.currentUrl };
  } });
  f.state.currentUrl = "https://zeta-ai.io/ko/rooms/room-123";
  await f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender);
  const delivered = (await f.take()).context;
  assert.equal(delivered.fields.recommendedProfile, input.fields.recommendedProfile);
  assert.equal(delivered.sources[0].url, profile);
  assert.equal(f.state.created.length, 1);
  assert.deepEqual(f.state.sent.map(call => call.message.type), ["ZETA_CHARACTER_SCREEN_CONTEXT", "ZETA_CHARACTER_COLLECT", "ZETA_CHARACTER_SCREEN_CONTEXT"]);
});

test("popup profile round trips may change query but cannot substitute the origin, plot or returned source", async () => {
  const variants = [
    { before: profile, after: profile + "?fromRoom=true", source: profile, code: null },
    { before: profile + "?entry=main", after: profile + "?fromRoom=true#intro", source: profile, code: null },
    { before: profile, after: profile.replace("example", "different"), source: profile, code: "CHANGED" },
    { before: "https://zeta-ai.io/ko/rooms/room-123", after: profile.replace("zeta-ai.io", "other.zeta-ai.io"), source: profile, code: "CHANGED" },
    { before: "https://zeta-ai.io/ko/rooms/room-123", after: lorebook, source: lorebook, code: "CHANGED" },
    { before: "https://zeta-ai.io/ko/rooms/room-123", after: profile, source: profile.replace("example", "different"), code: "DATA" },
    { before: "https://zeta-ai.io/ko/rooms/room-123", after: "https://zeta-ai.io/ko/rooms/room-123", source: profile, code: "SOURCE" }
  ];
  for (const item of variants) {
    const f = fixture({ sendMessage: async (_tabId, message, _options, state) => {
      if (message.type === "ZETA_CHARACTER_COLLECT") {
        state.currentUrl = item.after;
        return { ok: true, ...context(), sources: [{ label: "현재 공개 프로필", url: item.source }] };
      }
      return { ok: true, sourceUrl: state.currentUrl };
    } });
    f.state.currentUrl = item.before;
    const action = f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender);
    if (item.code) {
      await assert.rejects(action, { code: item.code });
      assert.equal(f.state.created.length, 0); assert.equal(f.state.writeKeys.length, 0);
    } else {
      assert.deepEqual(await action, { opened: true });
      assert.equal((await f.take()).context.sources[0].url, profile);
    }
  }
});
test("foreign senders and incorrect extension pages cannot stage, collect or consume settings", async () => {
  const { service, state } = fixture();
  for (const sender of [{ ...siteSender, id: "another-extension" }, { ...siteSender, frameId: 4 },
    { ...siteSender, url: "https://frame.pingpong.ai/v1/index.html" },
    ...["https://zeta-ai.io.evil.example/", "http://zeta-ai.io/", "https://user@zeta-ai.io/", "https://zeta-ai.io:8443/"]
      .map(url => ({ ...siteSender, url }))]) {
    await assert.rejects(service.handle({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context: context() }, sender), error => error.code === "SENDER");
  }
  for (const sender of [siteSender, { ...popupSender, url: popupSender.url + "?query=1" },
    { ...popupSender, url: popupSender.url + "#extra" }, { ...popupSender, id: "foreign" }]) {
    await assert.rejects(service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, sender), error => error.code === "SENDER");
  }
  assert.equal(state.created.length, 0);
  assert.equal(state.readKeys.length, 0);
  assert.equal(state.tabQueries.length, 0);
});

test("a profile opened by SPA navigation is imported using the current document URL", async () => {
  for (const oldUrl of ["https://zeta-ai.io/ko/rooms/previous", profile.replace("example", "previous")]) {
    const f = fixture();
    await f.service.handle({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context: context() }, { ...siteSender, url: oldUrl });
    assert.deepEqual((await f.take()).context.fields, { ...context().fields, episode: "" });
    assert.equal(f.state.sent.length, 2);
    assert.ok(f.state.sent.every(call => call.options.frameId === 0));
  }
});

test("handoff checks are bound to the sender document when Chrome supplies its ID", async () => {
  const f = fixture(), documentId = "original-document";
  await f.service.handle({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context: context() },
    { ...siteSender, url: "https://zeta-ai.io/ko/rooms/previous", documentId });
  assert.equal(f.state.sent.length, 2);
  assert.ok(f.state.sent.every(call => call.options.documentId === documentId && call.options.frameId === 0));
});

test("a current chat route and changed origin are rejected before storing a handoff", async () => {
  for (const [currentUrl, code] of [["https://zeta-ai.io/ko/rooms/current", "SOURCE"],
    [profile.replace("zeta-ai.io", "other.zeta-ai.io"), "CHANGED"]]) {
    const f = fixture(); f.state.currentUrl = currentUrl;
    await assert.rejects(f.open(), error => error.code === code);
    assert.equal(f.state.created.length, 0);
    assert.equal(f.state.readKeys.length, 0);
  }
});

test("handoff rejects a page change between its current-document checks", async () => {
  let reads = 0;
  const f = fixture({ sendMessage: async () => ({ ok: true, sourceUrl: ++reads === 1 ? profile : profile.replace("example", "another") }) });
  await assert.rejects(f.open(), error => error.code === "CHANGED");
  assert.equal(f.state.created.length, 0);
  assert.equal(f.state.writeKeys.length, 0);
});

test("unreachable and timed-out contexts report a connection failure, not a collapsed profile", async () => {
  for (const sendMessage of [async () => { throw new Error("private transport details"); },
    async () => ({ ok: false }), () => new Promise(() => {})]) {
    const f = fixture({ sendMessage, contextTimeoutMs: 10 });
    await assert.rejects(f.open(), error => {
      assert.equal(error.code, "CONNECTION");
      assert.match(error.message, /확장 연결/);
      assert.equal(error.message.includes("private"), false);
      return true;
    });
    assert.equal(f.state.created.length, 0);
  }
});
test("source URLs and data are validated before storage, preserving complete long input", async () => {
  const f = fixture();
  const bad = [
    { ...context(), apiKey: "do-not-reflect" },
    { ...context(), fields: { ...context().fields, target: "not-yet" } },
    { ...context(), sources: [{ label: "source", url: "https://zeta-ai.io.evil.example/ko/plots/example/profile" }] },
    { ...context(), sources: [{ label: "source", url: profile.replace("example", "different") }] },
    { ...context(), sources: [context().sources[0], { label: "linked", url: "https://other.zeta-ai.io/ko/lorebooks/world" }] },
    { ...context(), warnings: ["x".repeat(401)] }
  ];
  for (const value of bad) await assert.rejects(f.open(value), error => error.code === "DATA" && !error.message.includes("do-not-reflect"));
  assert.equal(f.state.readKeys.length, 0);
  const long = context(); long.fields.character = "설".repeat(35000);
  await f.open(long);
  assert.equal((await f.take()).context.fields.character, long.fields.character);
  long.fields.character = "설".repeat(40001);
  await assert.rejects(f.open(long), error => error.code === "LIMIT");
});
test("only the matching options URL consumes its token, and concurrent reads deliver it once", async () => {
  const f = fixture(); await f.open(); const token = f.token();
  for (const sender of [popupSender, siteSender, { ...optionsSender(token), frameId: 1 }, optionsSender(token.replace(/.$/, "f")),
    { ...optionsSender(token), url: optionsSender(token).url.replace("options.html#", "options.html?x=1#") }]) {
    await assert.rejects(f.service.handle({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, sender), error => error.code === "SENDER");
  }
  const settled = await Promise.allSettled([f.take(token), f.take(token)]);
  assert.equal(settled.filter(value => value.status === "fulfilled").length, 1);
  assert.equal(settled.find(value => value.status === "rejected").reason.code, "EXPIRED");
});
test("handoffs survive a worker recreation but expire after ten minutes", async () => {
  const f = fixture(); await f.open(); const token = f.token();
  const second = f.create();
  assert.equal((await second.handle({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, optionsSender(token))).context.fields.character, context().fields.character);
  await f.open(); f.state.time += Core.TTL_MS;
  await assert.rejects(f.take(), error => error.code === "EXPIRED");
  assert.deepEqual(f.state.values[Core.STORAGE_KEY].entries, {});
});
test("pending handoffs are capped at five and only their own oldest entries are pruned", async () => {
  const f = fixture();
  for (let i = 0; i < 6; i++) { await f.open(); f.state.time++; }
  const keys = Object.keys(f.state.values[Core.STORAGE_KEY].entries);
  assert.equal(keys.length, 5);
  assert.ok(!keys.includes(f.token(0)));
  assert.ok(keys.includes(f.token(5)));
  assert.equal(f.state.values.untouchedApiKey, "secret-not-to-be-read");
  await assert.rejects(f.take(f.token(0)), error => error.code === "EXPIRED");
});
test("tab creation failure removes the staged context while storage errors never open a tab", async () => {
  const f = fixture(); f.state.createFailure = true;
  await assert.rejects(f.open(), error => error.code === "OPEN");
  assert.deepEqual(f.state.values[Core.STORAGE_KEY].entries, {});
  f.state.createFailure = false; f.state.setFailure = true;
  await assert.rejects(f.open(), error => error.code === "STORAGE");
  assert.equal(f.state.created.length, 0);
  f.state.setFailure = false; await f.open();
  assert.equal(f.state.created.length, 1);
  f.state.getFailure = true;
  await assert.rejects(f.take(), error => error.code === "STORAGE");
  f.state.getFailure = false;
  assert.ok((await f.take()).context);
});
test("missing session storage does not fall back to persistent storage", async () => {
  const f = fixture(); delete f.chrome.storage.session;
  await assert.rejects(f.open(), error => error.code === "STORAGE");
  assert.equal(f.state.created.length, 0);
});
test("popup collection rejects changed pages and a different profile's returned source", async () => {
  const f = fixture({ sendMessage: async (_id, message, _options, state) => {
    if (message.type === "ZETA_CHARACTER_COLLECT") { state.currentUrl = profile.replace("example", "changed"); return { ok: true, ...context() }; }
    return { ok: true, sourceUrl: state.currentUrl };
  } });
  await assert.rejects(f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender), error => error.code === "CHANGED");
  assert.equal(f.state.created.length, 0);
  const other = fixture({ sendMessage: async (_id, message, _options, state) => message.type === "ZETA_CHARACTER_COLLECT"
    ? { ok: true, ...context(), sources: [{ label: "wrong", url: profile.replace("example", "other") }] }
    : { ok: true, sourceUrl: state.currentUrl } });
  await assert.rejects(other.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender), error => error.code === "DATA");
});
test("duplicate collection is blocked and a timed-out read cannot later open a page", async () => {
  let complete, markStarted;
  const pending = new Promise(resolve => { complete = resolve; });
  const started = new Promise(resolve => { markStarted = resolve; });
  const f = fixture({ collectTimeoutMs: 15, sendMessage: async (_id, message, _options, state) => {
    if (message.type === "ZETA_CHARACTER_COLLECT") { markStarted(); return pending; }
    return { ok: true, sourceUrl: state.currentUrl };
  } });
  const first = f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender);
  const timedOut = assert.rejects(first, error => error.code === "COLLECT");
  await started;
  await assert.rejects(f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender), error => error.code === "BUSY");
  await timedOut;
  complete({ ok: true, ...context() });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.created.length, 0);
});
test("malformed transfer storage is preserved and provider error details are never exposed", async () => {
  const f = fixture();
  const corrupt = { schemaVersion: 99, entries: {} }; f.state.values[Core.STORAGE_KEY] = clone(corrupt);
  await assert.rejects(f.open(), error => error.code === "STORAGE");
  assert.deepEqual(f.state.values[Core.STORAGE_KEY], corrupt);
  assert.equal(Core.safeError(new Error("secret debug error")).message.includes("secret"), false);
});

test("legacy text-only and single-image handoffs remain compatible without storing image bytes", async () => {
  const f = fixture();
  await f.open();
  const legacy = (await f.take()).context;
  assert.equal(Object.hasOwn(legacy, "profileImage"), false);
  assert.equal(Object.hasOwn(legacy, "profileImages"), false);
  const input = { ...context(), profileImage: { ...profileImage(), sourceUrl: profile + "?fromRoom=true" } };
  await f.open(input);
  input.profileImage.label = "changed after staging";
  const received = (await f.take()).context;
  assert.deepEqual(received.profileImage, profileImage());
  assert.equal(Object.hasOwn(received, "profileImages"), false);
  assert.deepEqual(Object.keys(received.profileImage).sort(), ["label", "sourceUrl", "url"]);
  assert.equal(JSON.stringify(f.state.values[Core.STORAGE_KEY]).includes("base64"), false);
});

test("thirty named profile images and the selected default survive worker recreation and one-use delivery", async () => {
  const f = fixture();
  const images = Array.from({ length: 30 }, (_, index) => profileImage(index));
  const input = { ...context(), profileImage: { ...images[3] }, profileImages: images };
  await f.open(input);
  const token = f.token();
  images[3].label = "changed after staging";
  const second = f.create();
  const delivered = await second.handle({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, optionsSender(token));
  assert.equal(delivered.context.profileImages.length, 30);
  assert.deepEqual(delivered.context.profileImage, profileImage(3));
  assert.deepEqual(delivered.context.profileImages[3], profileImage(3));
  assert.equal(f.state.created[0].url.includes("image.zeta-ai.io"), false);
  await assert.rejects(f.take(token), error => error.code === "EXPIRED");
});

test("popup collection keeps both the image list and default image alongside the settings", async () => {
  const image = profileImage();
  const f = fixture({ sendMessage: async (_id, message, _options, state) => message.type === "ZETA_CHARACTER_COLLECT"
    ? { ok: true, ...context(), profileImage: image, profileImages: [image, profileImage(1)] }
    : { ok: true, sourceUrl: state.currentUrl } });
  await f.service.handle({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }, popupSender);
  const received = (await f.take()).context;
  assert.deepEqual(received.profileImage, image);
  assert.deepEqual(received.profileImages, [image, profileImage(1)]);
});

test("image metadata is restricted to the observed public CDN path and the current profile source", async () => {
  const f = fixture(), image = profileImage();
  const badImages = [
    { ...image, url: image.url.replace("https:", "http:") },
    { ...image, url: image.url.replace("image.zeta-ai.io", "image.zeta-ai.io.evil.example") },
    { ...image, url: image.url.replace("image.zeta-ai.io", "sub.image.zeta-ai.io") },
    { ...image, url: image.url.replace("https://", "https://secret@") },
    { ...image, url: image.url.replace("image.zeta-ai.io", "image.zeta-ai.io:8443") },
    { ...image, url: image.url.replace("/profile-image/", "/other-image/") },
    { ...image, url: image.url.replace("/example/", "/example/../") },
    { ...image, url: image.url.replace("/example/", "/%2e%2e/") },
    { ...image, url: image.url.replace("image.webp", "image.svg") },
    { ...image, url: image.url + "#private" },
    { ...image, url: "data:image/png;base64,AAAA" },
    { ...image, url: "blob:https://zeta-ai.io/00000000" },
    { ...image, url: image.url + "x".repeat(2048) },
    { ...image, sourceUrl: profile.replace("example", "another") },
    { ...image, sourceUrl: lorebook },
    { ...image, label: " " }, { ...image, label: "x".repeat(101) },
    { ...image, dataBase64: "must-not-store" }, null
  ];
  for (const invalid of badImages) {
    await assert.rejects(f.open({ ...context(), profileImage: invalid }), error => error.code === "DATA");
    await assert.rejects(f.open({ ...context(), profileImages: [invalid] }), error => error.code === "DATA");
  }
  assert.equal(f.state.created.length, 0);
  assert.equal(f.state.readKeys.length, 0);
  await f.open({ ...context(), profileImage: { ...image, url: "https://image.zeta-ai.io/profile-image/example/image.jpeg" } });
  assert.match((await f.take()).context.profileImage.url, /image\.jpeg$/);
});

test("the image list is bounded and its default must be one of the same validated entries", async () => {
  const f = fixture(), image = profileImage();
  for (const extra of [
    { profileImage: image, profileImages: [] },
    { profileImage: image, profileImages: [profileImage(1)] },
    { profileImage: image, profileImages: [{ ...image, label: "different label" }] },
    { profileImages: Array.from({ length: 41 }, (_, i) => profileImage(i)) },
    { profileImages: {} }, { profileImages: null }
  ]) await assert.rejects(f.open({ ...context(), ...extra }), error => error.code === "DATA");
  const images = Array.from({ length: 40 }, (_, i) => profileImage(i));
  await f.open({ ...context(), profileImages: images });
  assert.deepEqual((await f.take()).context.profileImages, images);
});

test("invalid stored image metadata cannot bypass source validation after worker restart", async () => {
  const f = fixture();
  await f.open({ ...context(), profileImage: profileImage() });
  const token = f.token();
  f.state.values[Core.STORAGE_KEY].entries[token].context.profileImage.url = "https://evil.example/profile-image/stolen.png";
  const before = clone(f.state.values[Core.STORAGE_KEY]);
  const second = f.create();
  await assert.rejects(second.handle({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, optionsSender(token)), error => error.code === "STORAGE");
  assert.deepEqual(f.state.values[Core.STORAGE_KEY], before);
});

test("a plot cover image can be the default beside named character profile images", async () => {
  const f = fixture();
  const cover = { ...profileImage(), label: "작품 표지", url: "https://image.zeta-ai.io/plot-cover-image/example/cover.webp?w=1080&q=90&f=webp" };
  await f.open({ ...context(), profileImage: cover, profileImages: [cover, profileImage()] });
  const result = (await f.take()).context;
  assert.deepEqual(result.profileImage, cover);
  assert.deepEqual(result.profileImages, [cover, profileImage()]);
  for (const path of ["/other-cover-image/a/b.webp", "/plot-cover-image/a/../b/c.webp", "/plot-cover-image/a/%2e%2e/b/c.webp",
    "/plot-cover-image/a/b/c/d/e.webp", "/plot-cover-image/cover.webp"]) {
    await assert.rejects(f.open({ ...context(), profileImage: { ...cover, url: "https://image.zeta-ai.io" + path } }), { code: "DATA" });
  }
});
