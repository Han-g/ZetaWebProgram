"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { MessageChannel } = require("node:worker_threads");
const Bridge = require("../extension/src/character-recommended-bridge.js");
const PROFILE = "https://zeta-ai.io/ko/plots/example/profile";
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
function fixture({ initial = PROFILE, frameResult = allProfiles, directResult = null, installFrame = true, timeoutMs = 250 } = {}) {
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
  const top = Bridge.create({ ...options, doc: topDoc, win: topWin, reader: { async prepareRecommendedProfiles(doc, options) {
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
    assert.equal(f.top.hasMarker(), true); assert.deepEqual(await f.top.readViaChat(PROFILE), allProfiles);
    assert.deepEqual(f.actions, ["continue", "return"]); assert.equal(f.start.clicks, 0);
    assert.equal(f.state.windowReads, 0); assert.equal(f.state.frameCalls, 1);
    assert.equal(f.portMessages.some(message => message.data.type === "ZETA_RECOMMENDED_PROFILE_CANCEL"), false);
  } finally { f.close(); }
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
  try { assert.deepEqual(await direct.top.readViaChat(PROFILE), allProfiles); assert.deepEqual(direct.actions, ["start", "return"]); assert.equal(direct.state.frameCalls, 0); } finally { direct.close(); }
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
