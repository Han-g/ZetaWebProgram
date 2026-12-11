"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Bridge = require("../extension/src/character-recommended-bridge.js");
const PROFILE = "https://zeta-ai.io/ko/plots/example/profile";
const ROOM = "https://zeta-ai.io/ko/rooms/existing-room";
const FRAME = "https://frame.pingpong.ai/v2/index.html#host=https%3A%2F%2Fzeta-ai.io";
const READ = "ZETA_RECOMMENDED_PROFILE_READ", RESULT = "ZETA_RECOMMENDED_PROFILE_RESULT", CANCEL = "ZETA_RECOMMENDED_PROFILE_CANCEL";
const allProfiles = { count: 3, text: "[추천 대화 프로필 1]\n여우니름\n은거기인\n설명1\n\n[추천 대화 프로필 2]\n여우니름\n천마신교 부교주\n설명2\n\n[추천 대화 프로필 3]\n여우니름\n화산파 태상장로\n설명3" };
function surface(href) {
  const listeners = new Set(), win = { location: { href }, addEventListener(type, fn) { assert.equal(type, "message"); listeners.add(fn); },
    removeEventListener(type, fn) { listeners.delete(fn); }, emit(event) { for (const fn of [...listeners]) fn(event); } };
  win.top = win; win.parent = win; return win;
}
function node(label = "", attrs = {}) {
  return { textContent: label, attrs, style: {}, isConnected: true, parentElement: null, disabled: false, clicks: 0,
    getClientRects: () => [{}], getAttribute(name) { return this.attrs[name] ?? null; }, hasAttribute(name) { return Object.hasOwn(this.attrs, name); },
    click() { this.clicks++; if (this.onClick) this.onClick(); else throw new Error("Unapproved action"); } };
}
function fixture({ initial = PROFILE, frameResult = allProfiles, directResult = null, installFrame = true } = {}) {
  const topWin = surface(initial), childWin = surface(FRAME), actions = [], requests = [], responses = [];
  childWin.top = topWin; childWin.parent = topWin;
  const state = { frameResult, directResult, frameCalls: 0, directCalls: 0, frames: [], modals: [], marker: true };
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
  childWin.postMessage = (data, origin) => { requests.push({ data, origin }); childWin.emit({ source: topWin, origin: new URL(topWin.location.href).origin, data }); };
  topWin.postMessage = (data, origin) => { responses.push({ data, origin }); topWin.emit({ source: childWin, origin: new URL(childWin.location.href).origin, data }); };
  let serial = 0;
  const top = Bridge.create({ doc: topDoc, win: topWin, reader: { async prepareRecommendedProfiles(doc, options) {
    state.directCalls++; assert.equal(doc, topDoc); assert.equal(options.isCurrent(), true); return state.directResult;
  } }, timeoutMs: 60, pollMs: 2, replyTimeoutMs: 15, randomUUID: () => `request-nonce-${++serial}` });
  const frameReader = { async prepareRecommendedProfiles(doc, options) {
    state.frameCalls++; assert.equal(doc, frameDoc);
    return typeof state.frameResult === "function" ? state.frameResult(options) : state.frameResult;
  } };
  const child = installFrame ? Bridge.create({ doc: frameDoc, win: childWin, reader: frameReader }) : null;
  return { top, child, state, topWin, childWin, topDoc, frameDoc, frameReader, frame, resume, start, openProfile, marker, contents,
    actions, requests, responses, close() { top.destroy(); child?.destroy(); } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("URL helpers bind only HTTPS Zeta public profiles and rooms", () => {
  assert.deepEqual(Bridge.profileIdentity(PROFILE + "/?fromRoom=true#part"), { sourceUrl: PROFILE, origin: "https://zeta-ai.io", id: "example" });
  assert.equal(Bridge.isRoomUrl(ROOM), true); assert.equal(Bridge.isRoomUrl(PROFILE), false);
  for (const url of ["http://zeta-ai.io/ko/rooms/a", "https://zeta-ai.io.evil.test/ko/rooms/a", "https://user@zeta-ai.io/ko/rooms/a", "https://zeta-ai.io:444/ko/rooms/a", "https://zeta-ai.io/ko/rooms/a/other"]) {
    assert.equal(Bridge.isRoomUrl(url), false);
    assert.equal(Bridge.profileIdentity(url.replace("rooms/a", "plots/a/profile")), null);
  }
});

test("one round trip keeps every recommended profile and resumes before considering a new chat", async () => {
  const f = fixture();
  try {
    assert.equal(f.top.hasMarker(), true);
    const result = await f.top.readViaChat(PROFILE);
    assert.deepEqual(result, allProfiles);
    assert.deepEqual(f.actions, ["continue", "return"]);
    assert.equal(f.start.clicks, 0); assert.equal(f.resume.clicks, 1); assert.equal(f.openProfile.clicks, 1);
    assert.equal(Bridge.profileIdentity(f.topWin.location.href).sourceUrl, PROFILE);
    assert.equal(f.state.frameCalls, 1);
    assert.equal(f.requests[0].origin, "https://frame.pingpong.ai");
    assert.equal(f.responses[0].origin, "https://zeta-ai.io");
  } finally { f.close(); }
});

test("a start button is used only when no resume control exists and direct chooser reading needs no frame", async () => {
  const f = fixture({ directResult: allProfiles }); f.state.publicButtons = [f.start]; f.state.frames = [];
  try {
    assert.deepEqual(await f.top.readViaChat(PROFILE), allProfiles);
    assert.deepEqual(f.actions, ["start", "return"]); assert.equal(f.state.frameCalls, 0);
  } finally { f.close(); }
});

test("missing recommendations return null after bounded loading retries, then return to the original profile", async () => {
  const f = fixture({ frameResult: null });
  try {
    assert.equal(await f.top.readViaChat(PROFILE), null);
    assert.ok(f.state.frameCalls > 1); assert.deepEqual(f.actions, ["continue", "return"]);
  } finally { f.close(); }
});

test("parent ignores forged origin, source, nonce and room replies before accepting the bound frame", async () => {
  const f = fixture({ initial: ROOM, installFrame: false });
  f.childWin.postMessage = (data, origin) => {
    if (data.type !== READ) return;
    const valid = { type: RESULT, nonce: data.nonce, parentRoomUrl: ROOM, ok: true, result: allProfiles };
    for (const change of [ { origin: "https://evil.test" }, { source: {} }, { data: { ...valid, nonce: "wrong-nonce" } },
      { data: { ...valid, parentRoomUrl: ROOM + "?another" } } ]) {
      f.topWin.emit({ source: f.childWin, origin, data: valid, ...change });
    }
    f.topWin.emit({ source: f.childWin, origin, data: valid });
  };
  try { assert.deepEqual(await f.top.readInitialProfiles(), allProfiles); }
  finally { f.close(); }
});

test("malformed results and a replaced frame are rejected without accepting partial data", async () => {
  for (const result of [{ text: "a", count: 0 }, { text: "a", count: 1.5 }, { text: "", count: 3 }, { text: "a".repeat(40001), count: 3 }, { ...allProfiles, secret: true }]) {
    const f = fixture({ initial: ROOM, frameResult: result });
    try { await assert.rejects(f.top.readInitialProfiles(), /결과/); }
    finally { f.close(); }
  }
  const f = fixture({ initial: ROOM, installFrame: false });
  f.childWin.postMessage = data => {
    if (data.type !== READ) return;
    f.state.frames = [];
    f.topWin.emit({ source: f.childWin, origin: "https://frame.pingpong.ai", data: { type: RESULT, nonce: data.nonce, parentRoomUrl: ROOM, ok: true, result: allProfiles } });
  };
  try { await assert.rejects(f.top.readInitialProfiles(), /프레임이 바뀌었습니다/); }
  finally { f.close(); }
});

test("collection failures still return through the observed profile button without choosing, editing or saving a profile", async () => {
  const f = fixture({ frameResult() { throw new Error("추천 프로필 일부만 읽혀 중단했습니다."); } });
  try {
    await assert.rejects(f.top.readViaChat(PROFILE), /일부만 읽혀/);
    assert.deepEqual(f.actions, ["continue", "return"]);
    assert.equal(Bridge.profileIdentity(f.topWin.location.href).sourceUrl, PROFILE);
  } finally { f.close(); }
});

test("manual room navigation prevents both stale output and automatic return from the unfamiliar page", async () => {
  const f = fixture({ frameResult() { f.topWin.location.href = "https://zeta-ai.io/ko/rooms/manually-opened"; return allProfiles; } });
  try {
    await assert.rejects(f.top.readViaChat(PROFILE), /채팅방이 바뀌었습니다/);
    assert.deepEqual(f.actions, ["continue"]);
    assert.match(f.topWin.location.href, /manually-opened$/);
  } finally { f.close(); }
});

test("duplicate actions, disabled resume controls, multiple targets and blocking dialogs never cause extra navigation", async () => {
  const duplicate = fixture({ initial: ROOM, installFrame: false });
  duplicate.childWin.postMessage = () => {};
  try {
    const pending = duplicate.top.readInitialProfiles();
    await assert.rejects(duplicate.top.readInitialProfiles(), /읽고 있습니다/);
    duplicate.top.destroy(); await assert.rejects(pending, /취소/);
    assert.deepEqual(duplicate.actions, []);
  } finally { duplicate.close(); }
  for (const setup of [f => { f.resume.disabled = true; }, f => { f.state.publicButtons.push(node("이어하기")); }, f => { f.state.modals = [node("다른 창")]; }]) {
    const f = fixture(); setup(f);
    try { await assert.rejects(f.top.readViaChat(PROFILE)); assert.deepEqual(f.actions, []); }
    finally { f.close(); }
  }
  const frames = fixture({ initial: ROOM }); frames.state.frames.push({ ...frames.frame });
  try { await assert.rejects(frames.top.readInitialProfiles(), /프레임이 여러 개/); }
  finally { frames.close(); }
});

test("only the original plot may be returned and a missing return button produces a visible failure", async () => {
  for (const setup of [f => { f.openProfile.onClick = () => { f.actions.push("return"); f.topWin.location.href = "https://zeta-ai.io/ko/plots/other/profile"; }; },
    f => { f.state.roomButtons = []; }]) {
    const f = fixture(); setup(f);
    try { await assert.rejects(f.top.readViaChat(PROFILE), /프로필이 처음|이동 버튼/); }
    finally { f.close(); }
  }
});

test("frame authenticates parent window, Zeta origin, room URL and declared host before reading", async () => {
  const f = fixture({ initial: ROOM }), request = { type: READ, nonce: "request-nonce-999", parentRoomUrl: ROOM };
  try {
    for (const event of [{ source: {}, origin: "https://zeta-ai.io", data: request },
      { source: f.topWin, origin: "https://evil.test", data: request },
      { source: f.topWin, origin: "https://zeta-ai.io", data: { ...request, parentRoomUrl: PROFILE } },
      { source: f.topWin, origin: "https://other.zeta-ai.io", data: { ...request, parentRoomUrl: ROOM.replace("zeta-ai.io", "other.zeta-ai.io") } }]) f.childWin.emit(event);
    await tick(); assert.equal(f.state.frameCalls, 0); assert.equal(f.responses.length, 0);
    f.childWin.emit({ source: f.topWin, origin: "https://zeta-ai.io", data: request });
    await tick(); assert.equal(f.state.frameCalls, 1); assert.deepEqual(f.responses.find(response => response.data.ok === true).data.result, allProfiles);
  } finally { f.close(); }
});

test("frame serializes overlapping requests and stops an explicitly cancelled read", async () => {
  let release, guard;
  const f = fixture({ initial: ROOM, frameResult(options) { guard = options.isCurrent; return new Promise(resolve => { release = resolve; }); } });
  const request = nonce => ({ source: f.topWin, origin: "https://zeta-ai.io", data: { type: READ, nonce, parentRoomUrl: ROOM } });
  try {
    f.childWin.emit(request("request-nonce-one")); await tick();
    f.childWin.emit(request("request-nonce-two"));
    assert.equal(f.state.frameCalls, 1); assert.equal(f.responses.some(response => response.data.busy === true), true);
    f.childWin.emit({ ...request("request-nonce-one"), data: { type: CANCEL, nonce: "request-nonce-one", parentRoomUrl: ROOM } });
    assert.equal(guard(), false); release(allProfiles); await tick();
    assert.equal(f.responses.some(response => response.data.ok === true), false);
  } finally { f.close(); }
});

test("unresponsive frames time out and exact visible markers are limited to public profile pages", async () => {
  const f = fixture({ initial: ROOM, installFrame: false }); f.childWin.postMessage = () => {};
  try {
    assert.equal(f.top.hasMarker(), false);
    await assert.rejects(f.top.readInitialProfiles(), /응답을 기다리다/);
    f.topWin.location.href = PROFILE;
    assert.equal(f.top.hasMarker(), true);
    f.marker.textContent = "추천 대화 프로필 내용 예시"; assert.equal(f.top.hasMarker(), false);
    f.marker.textContent = "추천 대화 프로필"; f.marker.hidden = true; assert.equal(f.top.hasMarker(), false);
  } finally { f.close(); }
});

test("an acknowledged multi-card expansion is not cancelled by the shorter initial reply timeout", async () => {
  const f = fixture({ initial: ROOM, frameResult: async options => {
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.equal(options.isCurrent(), true);
    return allProfiles;
  } });
  try {
    assert.deepEqual(await f.top.readInitialProfiles(), allProfiles);
    assert.equal(f.state.frameCalls, 1);
    assert.equal(f.requests.filter(request => request.data.type === READ).length, 1);
  } finally { f.close(); }
});

test("changing only the public episode query invalidates a captured source before any navigation", async () => {
  const f = fixture({ initial: PROFILE + "?episode=two" });
  try { await assert.rejects(f.top.readViaChat(PROFILE + "?episode=one"), /공개 프로필이 바뀌었습니다/); assert.deepEqual(f.actions, []); }
  finally { f.close(); }
});
