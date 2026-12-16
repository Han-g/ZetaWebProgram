"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { MessageChannel } = require("node:worker_threads");
const Bridge = require("../extension/src/character-recommended-bridge.js");
const PROFILE = "https://zeta-ai.io/ko/plots/example/profile";
const PLOT = "https://zeta-ai.io/ko/plots/example";
const ROOM = "https://zeta-ai.io/ko/rooms/existing-room";
const FRAME = "https://frame.pingpong.ai/v2/index.html#host=https%3A%2F%2Fzeta-ai.io";
const READY = "ZETA_RECOMMENDED_PROFILE_READY";
const CONNECTED = "ZETA_RECOMMENDED_PROFILE_CONNECTED";
const RESULT = "ZETA_RECOMMENDED_PROFILE_RESULT";
const allProfiles = { count: 3, text: "[추천 대화 프로필 1]\n여우니름\n은거기인\n설명1\n\n[추천 대화 프로필 2]\n여우니름\n천마신교 부교주\n설명2\n\n[추천 대화 프로필 3]\n여우니름\n화산파 태상장로\n설명3" };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) {
  const deadline = Date.now() + 1000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error("Test condition timed out"); await delay(2); }
}
function events(target) {
  const listeners = new Map();
  return Object.assign(target, {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    emit(type, event = {}) { for (const fn of [...(listeners.get(type) || [])]) fn(event); }
  });
}
function surface(href) { const win = events({ location: { href } }); win.top = win; win.parent = win; return win; }
function node(label = "", attrs = {}) {
  return events({ textContent: label, attrs, style: {}, isConnected: true, parentElement: null, disabled: false, clicks: 0,
    getClientRects: () => [{}], getAttribute(name) { return this.attrs[name] ?? null; }, hasAttribute(name) { return Object.hasOwn(this.attrs, name); },
    click() { this.clicks++; if (this.onClick) this.onClick(); else throw new Error("Unapproved action"); }
  });
}
function fixture({ initial = PROFILE, frameResult = allProfiles, directResult = null, installFrame = true, timeoutMs = 250, isAllowed } = {}) {
  const topWin = surface(initial), childWin = surface(FRAME), channels = [], children = [], actions = [], ready = [], portMessages = [];
  childWin.top = topWin; childWin.parent = topWin;
  const state = { frameResult, directResult, frameCalls: 0, frames: [], modals: [], marker: true, windowReads: 0, dropReady: 0 };
  const resume = node("이어서 대화하기"), start = node("대화 시작하기"), openProfile = node("", { "aria-label": "Open plot profile" }), menu = node("", { "aria-label": "Open chat menu" });
  resume.onClick = () => { actions.push("continue"); topWin.location.href = ROOM; };
  start.onClick = () => { actions.push("start"); topWin.location.href = ROOM; };
  openProfile.onClick = () => { actions.push("return"); topWin.location.href = PROFILE + "?fromRoom=true"; };
  const frame = node("", { src: FRAME }); frame.contentWindow = childWin; state.frames = [frame];
  const marker = node("추천 대화 프로필"), contents = node(); contents.querySelectorAll = () => state.marker ? [marker] : [];
  state.publicButtons = [resume, start]; state.roomButtons = [openProfile, menu];
  const topDoc = { location: topWin.location, defaultView: { getComputedStyle: item => item.style }, querySelectorAll(selector) {
    if (selector === "button") return Bridge.profileIdentity(topWin.location.href) ? state.publicButtons : state.roomButtons;
    if (selector === '[role="dialog"], dialog') return state.modals;
    if (selector === "iframe[src]") return state.frames;
    if (selector === "#contents") return [contents];
    throw new Error(`Unexpected selector ${selector}`);
  } };
  const frameDoc = { location: childWin.location };
  childWin.postMessage = () => { state.windowReads++; throw new Error("Parent must never post to a navigating WindowProxy"); };
  topWin.postMessage = (data, origin, ports) => {
    assert.equal(origin, new URL(topWin.location.href).origin); assert.equal(data.type, READY);
    const event = { data, ports, origin: new URL(childWin.location.href).origin, source: childWin }; ready.push(event);
    if (state.dropReady > 0) { state.dropReady--; return; }
    topWin.emit("message", event);
  };
  let serial = 0;
  const options = { timeoutMs, pollMs: 2, replyTimeoutMs: 30, portTtlMs: 1000, randomUUID: () => `request-nonce-${++serial}` };
  function makeChannel() {
    const channel = new MessageChannel(); channels.push(channel);
    for (const [side, port] of [["child", channel.port1], ["parent", channel.port2]]) {
      const send = port.postMessage.bind(port);
      port.postMessage = data => { portMessages.push({ side, data }); return send(data); };
    }
    return channel;
  }
  const top = Bridge.create({ ...options, doc: topDoc, win: topWin, isAllowed, reader: { async prepareRecommendedProfiles(doc, options) {
    assert.equal(doc, topDoc); assert.equal(options.isCurrent(), true); return state.directResult;
  } } });
  function installChild() {
    const child = Bridge.create({ ...options, makeChannel, doc: frameDoc, win: childWin, reader: { async prepareRecommendedProfiles(doc, options) {
      state.frameCalls++; assert.equal(doc, frameDoc);
      return typeof state.frameResult === "function" ? state.frameResult(options) : state.frameResult;
    } } }); children.push(child); return child;
  }
  const child = installFrame ? installChild() : null;
  return { top, child, installChild, state, topWin, childWin, frame, resume, start, openProfile, marker,
    actions, ready, portMessages, channels, close() { top.destroy(); for (const item of children) item.destroy(); for (const channel of channels) { channel.port1.close(); channel.port2.close(); } } };
}

test("URL helpers bind only HTTPS Zeta public profiles and rooms", () => {
  assert.deepEqual(Bridge.profileIdentity(PROFILE + "/?fromRoom=true#part"), { sourceUrl: PROFILE, origin: "https://zeta-ai.io", id: "example" });
  assert.equal(Bridge.isRoomUrl(ROOM), true); assert.equal(Bridge.isRoomUrl(PROFILE), false);
  for (const url of ["http://zeta-ai.io/ko/rooms/a", "https://zeta-ai.io.evil.test/ko/rooms/a", "https://user@zeta-ai.io/ko/rooms/a", "https://zeta-ai.io:444/ko/rooms/a"]) assert.equal(Bridge.isRoomUrl(url), false);
});

test("one round trip reads every profile through the port and resumes before creating a chat", async () => {
  const f = fixture();
  try {
    assert.equal(f.top.hasMarker(), true);
    assert.deepEqual(await f.top.readViaChat(PROFILE, { confirmNewChat() { assert.fail("Existing room"); } }), allProfiles);
    assert.deepEqual(f.actions, ["continue", "return"]); assert.equal(f.start.clicks, 0);
    assert.equal(f.state.windowReads, 0); assert.equal(f.state.frameCalls, 1);
    assert.equal(f.portMessages.some(message => message.data.type === "ZETA_RECOMMENDED_PROFILE_CANCEL"), false);
  } finally { f.close(); }
});

test("new chat requires explicit opt-in even if the confirmation UI is unavailable", async () => {
  for (const label of ["대화 시작하기", "대화하기"]) {
    const f = fixture();
    try {
      f.start.textContent = label;
      f.state.publicButtons = [f.start];
      for (const confirmNewChat of [undefined, async () => false, () => "yes"]) {
        assert.deepEqual(await f.top.readViaChat(PROFILE, { optional: true, confirmNewChat }), { skipped: true });
      }
      assert.deepEqual(f.actions, []);
      assert.equal(f.state.frameCalls, 0);
    } finally { f.close(); }
  }
});

test("late approval cannot start a new chat after consent, navigation, modal or button changes", async () => {
  for (const cause of ["lock", "destroy", "pagehide", "origin", "query", "room", "modal", "replaced", "resume", "label", "disabled"]) {
    let allowed = true;
    const f = fixture({ isAllowed: () => allowed });
    try {
      f.state.publicButtons = [f.start];
      let answer, guard;
      const pending = f.top.readViaChat(PROFILE, { optional: true, confirmNewChat({ isCurrent }) {
        guard = isCurrent;
        return new Promise(resolve => { answer = resolve; });
      } });
      assert.equal(guard(), true);
      if (cause === "lock") allowed = false;
      if (cause === "destroy") f.top.destroy();
      if (cause === "pagehide") f.topWin.emit("pagehide");
      if (cause === "origin") f.topWin.location.href = PROFILE.replace("zeta-ai.io", "other.zeta-ai.io");
      if (cause === "query") f.topWin.location.href += "?episode=two";
      if (cause === "room") f.topWin.location.href = ROOM;
      if (cause === "modal") f.state.modals.push(node());
      if (cause === "replaced") f.state.publicButtons = [node("대화 시작하기")];
      if (cause === "resume") f.state.publicButtons.push(f.resume);
      if (cause === "label") f.start.textContent = "이어하기";
      if (cause === "disabled") f.start.disabled = true;
      if (["lock", "destroy", "pagehide", "origin", "query", "room"].includes(cause)) assert.equal(guard(), false);
      answer(true);
      await assert.rejects(pending, /취소|바뀌었습니다|다른 창|하나로 확인/);
      assert.deepEqual(f.actions, []);
    } finally { f.close(); }
  }
});

test("after explicit approval a new chat can pass through its own plot main page before opening the room", async () => {
  const f = fixture({ initial: PROFILE + "?episode=one" });
  f.state.publicButtons = [f.start];
  f.start.onClick = () => { f.topWin.location.href = PLOT + "/?fromProfile=true"; };
  try {
    let answer;
    const pending = f.top.readViaChat(f.topWin.location.href, { optional: true, confirmNewChat: () => new Promise(resolve => { answer = resolve; }) });
    assert.equal(f.start.clicks, 0);
    answer(true);
    await until(() => f.start.clicks === 1);
    assert.equal(f.start.clicks, 1);
    assert.equal(f.state.frameCalls, 0);
    f.topWin.location.href = ROOM;
    assert.deepEqual(await pending, allProfiles);
    assert.equal(f.state.frameCalls, 1);
    assert.equal(f.start.clicks, 1);
    assert.equal(f.openProfile.clicks, 1);
  } finally { f.close(); }
});

test("the optional route never accepts a different plot, origin, path, locale or a hop back", async () => {
  for (const next of [PLOT + "-other", PLOT.replace("zeta-ai", "other.zeta-ai"), PLOT + "/settings",
    PLOT.replace("/ko/", "/en/"), PLOT.replace("https://", "https://user@"), PROFILE, ROOM.replace("zeta-ai", "other.zeta-ai")]) {
    const f = fixture();
    f.resume.onClick = () => { f.topWin.location.href = PLOT; };
    try {
      const pending = f.top.readViaChat(PROFILE, { optional: true });
      f.topWin.location.href = next;
      await assert.rejects(pending, /예상하지 않은 화면/);
      assert.equal(f.state.frameCalls, 0);
      assert.equal(f.openProfile.clicks, 0);
    } finally { f.close(); }
  }
});

test("a different intermediate page or an interrupted plot transition cannot lead to a room read", async () => {
  for (const cause of ["other", "pointerdown", "keydown", "modal", "timeout"]) {
    const f = fixture({ timeoutMs: 45 });
    f.resume.onClick = () => { f.topWin.location.href = cause === "other" ? PLOT + "-other" : PLOT; };
    try {
      const pending = f.top.readViaChat(PROFILE, { optional: true });
      if (cause === "modal") f.state.modals = [node("dialog")];
      if (cause === "pointerdown" || cause === "keydown") {
        f.topWin.emit(cause, { isTrusted: true });
        f.topWin.location.href = ROOM;
      }
      await assert.rejects(pending, /예상하지 않은 화면|취소되었습니다|다른 창이 열려|이동하지 못했습니다/);
      assert.equal(f.resume.clicks, 1);
      assert.equal(f.state.frameCalls, 0);
      assert.equal(f.openProfile.clicks, 0);
    } finally { f.close(); }
  }
});

test("initial inherited-origin document receives no window request before the loaded child announces READY", async () => {
  const f = fixture({ initial: ROOM, installFrame: false }); f.childWin.location.href = "about:blank";
  try {
    const result = f.top.readInitialProfiles(); await delay(35);
    assert.equal(f.state.windowReads, 0); assert.equal(f.state.frameCalls, 0);
    f.childWin.location.href = FRAME; f.installChild();
    assert.deepEqual(await result, allProfiles); assert.equal(f.state.windowReads, 0);
  } finally { f.close(); }
});

test("lost READY is re-advertised and idle readiness never reads automatically", async () => {
  const f = fixture({ initial: ROOM, installFrame: false }); f.state.dropReady = 1;
  try {
    f.installChild(); await until(() => f.ready.length >= 2); assert.equal(f.state.frameCalls, 0);
    assert.deepEqual(await f.top.readInitialProfiles(), allProfiles); assert.equal(f.state.frameCalls, 1);
  } finally { f.close(); }
});

test("forged READY origin, source, URL and document identifiers cannot attach a channel", async () => {
  const f = fixture({ initial: ROOM, installFrame: false });
  try {
    for (const change of [{ origin: "https://evil.test" }, { source: {} }, { frameUrl: FRAME + "&wrong=1" }, { documentId: "bad" }]) {
      const channel = new MessageChannel(); f.channels.push(channel);
      const data = { type: READY, protocol: 1, documentId: "document-123", offerId: "offer-123", frameUrl: FRAME, ...change };
      let received = false; channel.port1.onmessage = () => { received = true; };
      f.topWin.emit("message", { data, ports: [channel.port2], source: change.source || f.childWin, origin: change.origin || "https://frame.pingpong.ai" });
      await delay(5); assert.equal(received, false);
    }
    f.installChild(); assert.deepEqual(await f.top.readInitialProfiles(), allProfiles);
  } finally { f.close(); }
});

test("port responses require matching document, offer, connection, room and request nonces", async () => {
  const f = fixture({ initial: ROOM, installFrame: false }), channel = new MessageChannel(); f.channels.push(channel);
  const identity = { documentId: "document-123", offerId: "offer-123" };
  channel.port1.onmessage = event => {
    const data = event.data;
    if (data.type === "ZETA_RECOMMENDED_PROFILE_CONNECT") channel.port1.postMessage({ ...data, type: CONNECTED });
    if (data.type !== "ZETA_RECOMMENDED_PROFILE_READ") return;
    const valid = { ...data, type: RESULT, ok: true, result: allProfiles };
    for (const field of ["documentId", "offerId", "connectNonce", "parentRoomUrl", "requestNonce"]) channel.port1.postMessage({ ...valid, [field]: "forged", result: { count: 1, text: "wrong" } });
    channel.port1.postMessage(valid);
  };
  try {
    f.topWin.emit("message", { source: f.childWin, origin: "https://frame.pingpong.ai", ports: [channel.port2], data: { type: READY, protocol: 1, ...identity, frameUrl: FRAME } });
    assert.deepEqual(await f.top.readInitialProfiles(), allProfiles);
  } finally { f.close(); }
});

test("episode-only settings reach recommendation generation from a profile or room, even when optional cards fail", async () => {
  const Adapter = require("../extension/src/character-adapter.js");
  const prompts = require("../extension/src/character-screen-prompt.js");
  const Design = require("../extension/src/character-design-core.js");
  const episode = "마지막 기차가 떠난 뒤, 빈 역에서 낯선 편지를 발견했다.";
  const incomplete = () => { throw new Error("추천 대화 프로필의 상세 내용을 끝까지 확인하지 못했습니다."); };
  for (const scenario of [
    { marker: false, actions: [] },
    { buttons: false, actions: [] },
    { frameResult: null, actions: ["continue", "return"], timeoutMs: 110 },
    { frameResult: incomplete, actions: ["continue", "return"] },
    { initial: ROOM, frameResult: incomplete, actions: ["return"] },
    { initial: ROOM, installFrame: false, actions: ["return"], timeoutMs: 75 },
    { frameResult: allProfiles, actions: ["continue", "return"] }
  ]) {
    const f = fixture(scenario);
    if (scenario.marker === false) f.state.marker = false;
    if (scenario.buttons === false) f.state.publicButtons = [];
    let receive, adapter;
    try {
      adapter = Adapter.install({ doc: {}, win: f.topWin, prompts, bridge: { ...Bridge, create: () => f.top },
        chromeApi: { runtime: { id: "self", onMessage: { addListener(fn) { receive = fn; } } } },
        panels: { mount: () => ({ destroy() {} }) },
        reader: { readDocument(_doc, url) {
          assert.equal(Bridge.profileIdentity(url)?.sourceUrl, PROFILE);
          return { kind: "profile", sourceUrl: url, fields: { episode }, warnings: [], lorebookUrls: [] };
        } }
      });
      const result = await new Promise(resolve => receive({ type: "ZETA_CHARACTER_COLLECT" }, { id: "self" }, resolve));
      assert.equal(result.ok, true, result.error);
      assert.deepEqual(f.actions, scenario.actions);
      assert.equal(result.fields.episode, episode);
      const hasCards = scenario.frameResult === allProfiles;
      assert.equal(result.fields.recommendedProfile, hasCards ? allProfiles.text : "");
      assert.equal(result.warnings.some(text => text.includes("건너뛰었습니다")), !hasCards && scenario.marker !== false);
      const request = Design.buildRequest(result.fields, { sources: result.sources });
      assert.ok(request.text.includes(episode));
      assert.equal(request.sourceIds.includes("recommended-player-profiles"), hasCards);
      assert.equal(request.text.includes("번호·이름별 모든 프로필"), hasCards);
    } finally { adapter?.destroy(); f.close(); }
  }
});

test("optional profiles never permit another plot, a lost return route or a cancelled read", async () => {
  for (const mode of ["other-plot", "no-return", "cancel", "other-room"]) {
    const f = fixture({ frameResult: () => {
      if (mode === "cancel") f.topWin.emit("pagehide");
      if (mode === "other-room") { f.topWin.location.href = ROOM + "-other"; f.topWin.emit("popstate"); }
      throw new Error("카드 상세 설명 미확인");
    } });
    try {
      if (mode === "other-plot") f.openProfile.onClick = () => { f.topWin.location.href = PROFILE.replace("example", "other"); };
      if (mode === "no-return") f.state.roomButtons = [];
      await assert.rejects(f.top.readViaChat(PROFILE, { optional: true }),
        /처음 읽던 플롯과 다릅니다|이동 버튼|취소되었습니다|채팅방이 바뀌었습니다/);
      if (mode === "cancel" || mode === "other-room") assert.equal(f.openProfile.clicks, 0);
    } finally { f.close(); }
  }
});

test("missing readiness is a connection failure, while a connected empty chooser returns null", async () => {
  const missing = fixture({ initial: ROOM, installFrame: false, timeoutMs: 55 });
  try { await assert.rejects(missing.top.readInitialProfiles(), /연결이 준비되지/); assert.equal(missing.state.windowReads, 0); } finally { missing.close(); }
  const empty = fixture({ initial: ROOM, frameResult: null, timeoutMs: 55 });
  try { assert.equal(await empty.top.readInitialProfiles(), null); assert.ok(empty.state.frameCalls > 0); } finally { empty.close(); }
});

test("same-src document replacement cancels the old reader and rejects its late result", async () => {
  let release, oldGuard;
  const f = fixture({ initial: ROOM, frameResult(options) { oldGuard = options.isCurrent; return new Promise(resolve => { release = resolve; }); } });
  try {
    const pending = f.top.readInitialProfiles(); await until(() => !!release);
    f.childWin.emit("pagehide"); f.child.destroy(); f.frame.emit("load"); assert.equal(oldGuard(), false);
    f.state.frameResult = allProfiles; f.installChild(); release({ count: 1, text: "stale document" });
    assert.deepEqual(await pending, allProfiles); assert.equal(f.state.windowReads, 0);
  } finally { f.close(); }
});

test("room navigation cancels a pending read and prevents returning into a different room", async () => {
  let release, guard;
  const f = fixture({ frameResult(options) { guard = options.isCurrent; return new Promise(resolve => { release = resolve; }); } });
  try {
    const pending = f.top.readViaChat(PROFILE); const rejected = assert.rejects(pending, /채팅방이 바뀌었습니다/);
    await until(() => !!release); f.topWin.location.href = ROOM + "-other"; f.topWin.emit("popstate");
    await rejected; await until(() => !guard()); release(allProfiles);
    assert.deepEqual(f.actions, ["continue"]); assert.equal(f.state.windowReads, 0);
  } finally { f.close(); }
});

test("pagehide pauses the channel and pageshow reconnects without unsolicited reading", async () => {
  const f = fixture({ initial: ROOM });
  try {
    assert.deepEqual(await f.top.readInitialProfiles(), allProfiles);
    f.topWin.emit("pagehide"); f.childWin.emit("pagehide"); await delay(5); const calls = f.state.frameCalls;
    f.topWin.emit("pageshow"); f.childWin.emit("pageshow"); await delay(5); assert.equal(f.state.frameCalls, calls);
    assert.deepEqual(await f.top.readInitialProfiles(), allProfiles);
  } finally { f.close(); }
});

test("timeout cancels the child and destroy stops pending readers", async () => {
  for (const destroy of [false, true]) {
    let release, guard;
    const f = fixture({ initial: ROOM, timeoutMs: 65, frameResult(options) { guard = options.isCurrent; return new Promise(resolve => { release = resolve; }); } });
    try {
      const pending = f.top.readInitialProfiles(); const rejected = assert.rejects(pending, destroy ? /취소/ : /응답을 기다리다/);
      await until(() => !!release); if (destroy) f.top.destroy();
      await rejected; await until(() => !guard()); release(allProfiles); assert.equal(f.state.windowReads, 0);
    } finally { f.close(); }
  }
});

test("multi-card reads survive the shorter connection handshake deadline", async () => {
  const f = fixture({ initial: ROOM, frameResult: async options => { await delay(60); assert.equal(options.isCurrent(), true); return allProfiles; } });
  try { assert.deepEqual(await f.top.readInitialProfiles(), allProfiles); assert.equal(f.state.frameCalls, 1); } finally { f.close(); }
});

test("malformed results fail without partial import and still return through the profile button", async () => {
  for (const result of [{ text: "a", count: 0 }, { text: "a".repeat(40001), count: 3 }, { ...allProfiles, extra: true }]) {
    const f = fixture({ frameResult: result });
    try { await assert.rejects(f.top.readViaChat(PROFILE), /결과/); assert.deepEqual(f.actions, ["continue", "return"]); } finally { f.close(); }
  }
});

test("direct chooser reading uses no frame; disabled or ambiguous navigation remains blocked", async () => {
  const direct = fixture({ directResult: allProfiles }); direct.state.publicButtons = [direct.start]; direct.state.frames = [];
  try { assert.deepEqual(await direct.top.readViaChat(PROFILE, { confirmNewChat: () => true }), allProfiles); assert.deepEqual(direct.actions, ["start", "return"]); assert.equal(direct.state.frameCalls, 0); } finally { direct.close(); }
  for (const setup of [f => { f.resume.disabled = true; }, f => { f.state.publicButtons.push(node("이어하기")); }, f => { f.state.modals = [node("dialog")]; }]) {
    const f = fixture(); setup(f);
    try { await assert.rejects(f.top.readViaChat(PROFILE)); assert.deepEqual(f.actions, []); } finally { f.close(); }
  }
});

test("duplicate reads, ambiguous frames, changed episode queries and mismatched return plots are rejected", async () => {
  const duplicate = fixture({ initial: ROOM, installFrame: false });
  try {
    const pending = duplicate.top.readInitialProfiles(); const rejected = assert.rejects(pending, /취소/);
    await assert.rejects(duplicate.top.readInitialProfiles(), /읽고 있습니다/); duplicate.top.destroy(); await rejected;
  } finally { duplicate.close(); }
  const frames = fixture({ initial: ROOM }); frames.state.frames.push({ ...frames.frame });
  try { await assert.rejects(frames.top.readInitialProfiles(), /프레임이 여러 개/); } finally { frames.close(); }
  const changed = fixture({ initial: PROFILE + "?episode=two" });
  try { await assert.rejects(changed.top.readViaChat(PROFILE + "?episode=one"), /공개 프로필이 바뀌었습니다/); assert.deepEqual(changed.actions, []); } finally { changed.close(); }
  const wrong = fixture(); wrong.openProfile.onClick = () => { wrong.topWin.location.href = PROFILE.replace("example", "other"); };
  try { await assert.rejects(wrong.top.readViaChat(PROFILE), /처음 읽던 플롯과 다릅니다/); } finally { wrong.close(); }
});
