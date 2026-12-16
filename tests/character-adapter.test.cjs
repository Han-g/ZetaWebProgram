"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Adapter = require("../extension/src/character-adapter.js");
const Prompts = require("../extension/src/character-screen-prompt.js");
const profile = "https://zeta-ai.io/ko/plots/example/profile";
const lorebook = "https://zeta-ai.io/ko/lorebooks/example";
function fixture({ frame = false, send, prepare, bridgeFactory, lorebooks, confirmNewChat } = {}) {
  const state = { reads: [], sends: [], listeners: new Set(), events: new Map(), mounts: 0, open: false, destroyed: false,
    source: { kind: "profile", sourceUrl: profile, fields: { concept: "왕국", worldbook: "", character: "기록관" }, warnings: [], lorebookUrls: [] } };
  const win = { location: { href: profile }, addEventListener(name, fn) { state.events.set(name, fn); }, removeEventListener(name) { state.events.delete(name); } };
  win.top = frame ? {} : win;
  const chromeApi = { runtime: { id: "own-extension", onMessage: {
    addListener(fn) { state.listeners.add(fn); }, removeListener(fn) { state.listeners.delete(fn); }
  }, async sendMessage(message) { state.sends.push(structuredClone(message)); return send ? send(message) : { ok: true, opened: true }; } } };
  Object.defineProperty(chromeApi, "storage", { get() { throw new Error("Page must not access storage"); } });
  const instance = Adapter.install({ doc: {}, win, chromeApi, prompts: Prompts, lorebooks,
    bridge: bridgeFactory?.(state, win),
    reader: { prepareDocument: prepare ? (_doc, url) => prepare(state, url) : undefined,
      readDocument(_doc, url) { state.reads.push(url); return structuredClone(state.source); } },
    panels: { mount(callbacks) { state.mounts++; state.callbacks = callbacks; return {
      confirmNewChat, setOpen(value) { state.open = value; }, destroy() { state.destroyed = true; }
    }; } } });
  const dispatch = (message, sender = { id: chromeApi.runtime.id }) => new Promise(resolve => {
    const fn = [...state.listeners][0]; if (!fn) return resolve(undefined);
    let responded = false;
    const pending = fn(message, sender, result => { responded = true; resolve(result); });
    if (pending !== true && !responded) resolve(undefined);
  });
  return { state, win, instance, dispatch };
}

test("top page installs a dormant panel; frames install neither reader nor duplicate launcher", () => {
  const top = fixture(), frame = fixture({ frame: true });
  assert.equal(top.state.mounts, 1);
  assert.equal(top.state.listeners.size, 1);
  assert.equal(top.state.reads.length, 0);
  assert.equal(top.state.sends.length, 0);
  assert.equal(frame.instance, null);
  assert.equal(frame.state.mounts, 0);
  assert.equal(frame.state.listeners.size, 0);
  assert.equal(frame.state.reads.length, 0);
});

test("the panel opens a generation page from a chat without ever reading profile settings", async () => {
  const f = fixture();
  f.win.location.href = "https://zeta-ai.io/ko/rooms/current-room";
  f.state.source = null;
  await f.state.callbacks.onOpenOptions();
  assert.deepEqual(f.state.reads, []);
  assert.deepEqual(f.state.sends, [{ type: "ZETA_IMAGE_SETTINGS_OPEN" }]);
});

test("own popup opens panel and current SPA URL is read on demand, without legacy observer routes", async () => {
  const f = fixture();
  assert.equal(await f.dispatch({ type: "ZETA_CHARACTER_PANEL_OPEN" }, { id: "foreign" }), undefined);
  assert.equal(f.state.open, false);
  assert.deepEqual(await f.dispatch({ type: "ZETA_CHARACTER_PANEL_OPEN" }), { ok: true });
  assert.equal(f.state.open, true);
  f.win.location.href = profile.replace("example", "next");
  f.state.source.sourceUrl = f.win.location.href;
  assert.deepEqual(await f.dispatch({ type: "ZETA_CHARACTER_SCREEN_CONTEXT" }), { ok: true, sourceUrl: f.win.location.href });
  assert.equal(f.state.reads.length, 0);
  const collected = await f.dispatch({ type: "ZETA_CHARACTER_COLLECT" });
  assert.equal(collected.ok, true);
  assert.equal(collected.sources[0].url, f.win.location.href);
  assert.ok(f.state.reads.every(url => url === f.win.location.href));
  const reads = f.state.reads.length;
  assert.equal(await f.dispatch({ type: "ZETA_PROBE_GET" }), undefined);
  assert.equal(f.state.reads.length, reads);
});

test("all five lorebook links and profile image are handed off without any lorebook fetch", async () => {
  const f = fixture({ send: async message => {
    assert.notEqual(message.type, "ZETA_CHARACTER_LOREBOOK_READ");
    return { ok: true, opened: true };
  } });
  const links = Array.from({ length: 5 }, (_, index) => lorebook + (index + 1));
  f.state.source.lorebookUrls = links;
  f.state.source.profileImage = { url: "https://image.zeta-ai.io/profile-image/example/character/image.webp", sourceUrl: profile, label: "참고 이미지" };
  await f.state.callbacks.onImport();
  assert.deepEqual(f.state.sends.map(item => item.type), ["ZETA_CHARACTER_CONTEXT_OPEN"]);
  const context = f.state.sends.at(-1).context;
  for (const url of links) assert.ok(context.fields.worldbook.includes(url));
  assert.deepEqual(context.sources.slice(1).map(item => item.url), links);
  assert.deepEqual(context.profileImage, f.state.source.profileImage);
  await f.state.callbacks.onOpenOptions();
  assert.deepEqual(f.state.sends.at(-1), { type: "ZETA_IMAGE_SETTINGS_OPEN" });
});

test("navigation before collected links are handed off prevents a stale handoff", async () => {
  const f = fixture();
  f.state.source.lorebookUrls = [lorebook];
  const pending = f.state.callbacks.onImport();
  f.win.location.href = profile.replace("example", "another");
  await assert.rejects(pending, /페이지|설정/);
  assert.equal(f.state.sends.some(item => item.type === "ZETA_CHARACTER_CONTEXT_OPEN"), false);
});

test("an explicit import keeps successful bodies separate from the 40,000-character profile and identifies failed cards", async () => {
  const books = [{ url: lorebook, title: "달의 규칙", text: "규".repeat(50000) }];
  let count = 0;
  const f = fixture({ lorebooks: { async collect({ sources }) {
    assert.deepEqual(sources.map(item => item.url), [profile, lorebook, lorebook + "B"]);
    count++;
    return { books, failures: ["2번 본문 미확인"] };
  } } });
  f.state.source.lorebookUrls = [lorebook, lorebook + "B"];
  assert.equal(count, 0);
  const result = await f.state.callbacks.onImport();
  assert.equal(count, 1);
  assert.match(result, /설정집 본문 1\/2개/);
  const context = f.state.sends.at(-1).context;
  assert.deepEqual(context.lorebooks, books);
  assert.equal(context.fields.worldbook, `설정집 1: ${lorebook}\n설정집 2: ${lorebook}B`);
  assert.match(context.warnings.join("\n"), /2번 본문 미확인/);
  assert.doesNotMatch(context.warnings.join("\n"), /설정집 링크만 수집했습니다|확인하지 않았습니다/);
});

test("standalone lorebook information imports carry an explicit URL and preserve the body", async () => {
  const books = [{ url: lorebook, title: "단독 설정집", text: "첫 장면의 약속을 유지한다." }];
  const f = fixture({ lorebooks: { collect: async () => ({ books, failures: [] }) } });
  f.win.location.href = lorebook;
  f.state.source = { kind: "lorebook", sourceUrl: lorebook, fields: {}, warnings: [], lorebookUrls: [] };
  const result = await f.dispatch({ type: "ZETA_CHARACTER_COLLECT" });
  assert.equal(result.fields.worldbook, `설정집 1: ${lorebook}`);
  assert.deepEqual(result.lorebooks, books);
  assert.deepEqual(result.warnings, []);
});

test("retired body-read messages never scan the page and standalone lorebooks use the normal collection route", async () => {
  const f = fixture();
  assert.equal((await f.dispatch({ type: "ZETA_CHARACTER_SCREEN_READ", kind: "lorebook" })).code, "FEATURE_UNAVAILABLE");
  assert.equal(f.state.reads.length, 0);
  f.win.location.href = lorebook;
  f.state.source = { kind: "lorebook", sourceUrl: lorebook, fields: { worldbook: "규칙" }, warnings: [], lorebookUrls: [] };
  assert.equal((await f.dispatch({ type: "ZETA_CHARACTER_SCREEN_READ", kind: "lorebook" })).code, "FEATURE_UNAVAILABLE");
  assert.equal(f.state.reads.length, 0);
  const result = await f.dispatch({ type: "ZETA_CHARACTER_COLLECT" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.sources.map(item => item.url), [lorebook]);
  assert.ok(result.fields.worldbook.includes(lorebook));
  assert.equal(result.fields.worldbook.includes("규칙"), false);
  assert.deepEqual(f.state.sends, []);
  f.state.events.get("pagehide")({ persisted: true });
  assert.equal(f.state.destroyed, false);
  f.state.events.get("pagehide")({ persisted: false });
  assert.equal(f.state.destroyed, true);
  assert.equal(f.state.listeners.size, 0);
  await assert.rejects(f.instance.collect(), /연결이 종료/);
});

test("episode preparation completes before reading and blocks duplicate reveal actions", async () => {
  let finish, prepares = 0;
  const f = fixture({ prepare: async state => {
    prepares++;
    await new Promise(resolve => { finish = resolve; });
    state.source.fields.episode = "펼쳐진 에피소드의 마지막 대사까지";
  } });
  const pending = f.instance.collect();
  assert.equal(prepares, 1);
  assert.equal(f.state.reads.length, 0);
  await assert.rejects(f.instance.collect(), /읽는 중/);
  assert.equal(prepares, 1);
  finish();
  assert.equal((await pending).fields.episode, "펼쳐진 에피소드의 마지막 대사까지");
});

test("episode preparation failure preserves the source and never opens an incomplete handoff", async () => {
  const f = fixture({ prepare: async () => { throw new Error("에피소드를 끝까지 펼치지 못했습니다."); } });
  const before = structuredClone(f.state.source);
  await assert.rejects(f.state.callbacks.onImport(), /에피소드/);
  assert.deepEqual(f.state.reads, []);
  assert.deepEqual(f.state.sends, []);
  assert.deepEqual(f.state.source, before);
});

test("panel import success reports exact collected lengths including missing optional material", async () => {
  const f = fixture();
  f.state.source.fields = { episode: "가".repeat(1234), concept: "", character: "기록관", worldbook: "" };
  const status = await f.state.callbacks.onImport();
  assert.match(status, /에피소드 1,234자 · 소개 0자 · 캐릭터 3자/);
  assert.match(status, /기존 초안은 작업 화면에서 확인/);
  assert.equal(f.state.sends.at(-1).context.fields.episode, f.state.source.fields.episode);
});

test("a public profile round trip appends every recommended profile without replacing captured episode material", async () => {
  const calls = [], text = "[추천 대화 프로필 1]\n은거기인\n\n[추천 대화 프로필 2]\n천마신교 부교주\n\n[추천 대화 프로필 3]\n화산파 태상장로";
  const f = fixture({ bridgeFactory: (state, win) => ({ isRoomUrl: () => false, create: () => ({
    hasMarker: () => true,
    async readViaChat(url) { calls.push(url); win.location.href = profile + "?fromRoom=true"; return { text, count: 3 }; }
  }) }) });
  f.state.source.fields.episode = "처음 선택한 에피소드";
  await f.state.callbacks.onImport();
  assert.deepEqual(calls, [profile]);
  const delivered = f.state.sends.at(-1).context;
  assert.equal(delivered.fields.episode, "처음 선택한 에피소드");
  assert.equal(delivered.fields.recommendedProfile, text);
  assert.equal(delivered.fields.character, "기록관");
  assert.equal(delivered.sources[0].url, profile);
});

test("initial room collects recommendation cards before opening the public source, never reading chat as settings", async () => {
  const calls = [], room = "https://zeta-ai.io/ko/rooms/room-one";
  const f = fixture({ bridgeFactory: (state, win) => ({ isRoomUrl: url => url === room,
    profileIdentity: url => ({ sourceUrl: url.split("?")[0] }), create: () => ({
    async readInitialProfiles() { calls.push("cards"); return { text: "프로필 A\n프로필 B", count: 2 }; },
    async openPublicProfile(url) { assert.equal(url, room); calls.push("public"); win.location.href = profile + "?fromRoom=true"; state.source.sourceUrl = win.location.href; return profile; },
    hasMarker() { throw new Error("must not enter room twice"); }
  }) }) });
  f.win.location.href = room;
  const result = await f.instance.collect();
  assert.deepEqual(calls, ["cards", "public"]);
  assert.equal(result.fields.recommendedProfile, "프로필 A\n프로필 B");
  assert.ok(f.state.reads.every(url => url === profile + "?fromRoom=true"));
});

test("skipping a new chat still delivers the episode and linked lorebook through popup and panel", async () => {
  for (const popup of [true, false]) {
    let asked = 0;
    const books = [{ url: lorebook, title: "항구", text: "첫 장면은 부두에서 시작한다." }];
    const f = fixture({
      confirmNewChat({ isCurrent }) { assert.ok(isCurrent()); asked++; return false; },
      lorebooks: { collect: async () => ({ books, failures: [] }) },
      bridgeFactory: () => ({ isRoomUrl: () => false, create: () => ({
        hasMarker: () => true, async readViaChat(url, options) {
          assert.equal(url, profile);
          assert.equal(await options.confirmNewChat({ isCurrent: () => true }), false);
          return { skipped: true };
        }
      }) })
    });
    f.state.source.fields.episode = "항구의 안개";
    f.state.source.lorebookUrls = [lorebook];
    if (!popup) await f.state.callbacks.onImport();
    const result = popup ? await f.dispatch({ type: "ZETA_CHARACTER_COLLECT" }) : f.state.sends.at(-1).context;
    assert.equal(asked, 1);
    assert.equal(result.fields.recommendedProfile, "");
    assert.equal(result.fields.episode, "항구의 안개");
    assert.deepEqual(result.lorebooks, books);
    assert.match(result.warnings.join(" "), /새 대화방을 열지 않고/);
    assert.doesNotMatch(result.warnings.join(" "), /초기 선택 목록/);
  }
});

test("approval is invalid if the episode changes at the same URL", async () => {
  const f = fixture({
    confirmNewChat() { f.state.source.fields.episode = "다른 에피소드"; return true; },
    bridgeFactory: () => ({ isRoomUrl: () => false, create: () => ({
      hasMarker: () => true, async readViaChat(_, options) { return options.confirmNewChat({ isCurrent: () => true }); }
    }) })
  });
  await assert.rejects(f.state.callbacks.onImport(), /작품 설정이 바뀌었습니다/);
  assert.deepEqual(f.state.sends, []);
});

test("missing initial recommendation cards are explicit and do not substitute a personal profile", async () => {
  const f = fixture({ bridgeFactory: () => ({ isRoomUrl: () => false, create: () => ({
    hasMarker: () => true, async readViaChat() { return null; }
  }) }) });
  const result = await f.instance.collect();
  assert.equal(result.fields.recommendedProfile, "");
  assert.ok(result.warnings.some(text => text.includes("초기 선택 목록") && text.includes("개인 프로필")));
});

test("over-limit combined references and failed navigation never hand off partial profiles", async () => {
  for (const broken of [false, true]) {
    const f = fixture({ bridgeFactory: () => ({ isRoomUrl: () => false, create: () => ({
      hasMarker: () => true,
      async readViaChat() { if (broken) throw new Error("페이지가 바뀌었습니다."); return { text: "가".repeat(40000), count: 3 }; }
    }) }) });
    await assert.rejects(f.state.callbacks.onImport(), broken ? /페이지/ : /40,000/);
    assert.equal(f.state.sends.length, 0);
  }
});
