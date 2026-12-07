"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Launcher = require("../extension/src/panel-launcher.js");
const frameUrl = "https://frame.pingpong.ai/v1/index.html#run=example&host=https%3A%2F%2Fzeta-ai.io&locale=ko";
const roomUrl = "https://zeta-ai.io/ko/rooms/example";
const profileUrl = "https://zeta-ai.io/ko/plots/example/profile";
const extensionId = "own-extension";
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function frame(src = frameUrl, overrides = {}) {
  return { src, isConnected: true, style: { display: "block", visibility: "visible", opacity: "1" },
    getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 100, left: 240, bottom: 900, right: 720, width: 480, height: 800 }),
    ...overrides };
}
function setup({ child = false, href = child ? frameUrl : roomUrl, frames = [], send, timeoutMs = 100 } = {}) {
  const state = { frames, opens: [], launcher: [], notices: [], messages: [], open: false };
  const win = { location: { href }, innerWidth: 1000, innerHeight: 1000, getComputedStyle: node => node.style };
  win.top = child ? {} : win;
  const panel = { setOpen(value) { state.open = value; state.opens.push(value); }, isOpen: () => state.open,
    setLauncherVisible(value) { state.launcher.push(value); },
    notify(value) { state.notices.push(value); } };
  const controller = Launcher.createController({ doc: { querySelectorAll: () => state.frames }, win, panel, extensionId, timeoutMs,
    sendMessage: message => { state.messages.push(message); return send ? send(message) : Promise.resolve({ ok: true }); } });
  return { state, win, panel, controller };
}

test("only an HTTPS chat frame with exactly one valid Zeta host is accepted", () => {
  assert.equal(Launcher.chatFrameUrl(frameUrl), frameUrl);
  assert.ok(Launcher.chatFrameUrl(frameUrl.replace("zeta-ai.io", "sub.zeta-ai.io")));
  for (const value of [null, "", "https://frame.pingpong.ai/v1/index.html", frameUrl.replace("https:", "http:"),
    frameUrl.replace("frame.pingpong.ai", "frame.pingpong.ai.evil.example"), frameUrl.replace("frame.pingpong.ai", "user@frame.pingpong.ai"),
    frameUrl.replace("frame.pingpong.ai", "frame.pingpong.ai:8443"), frameUrl.replace("/v1/index.html", "/other.html"),
    frameUrl.replace("#", "?secret=1#"), frameUrl.replace("zeta-ai.io", "zeta-ai.io.evil.example"),
    frameUrl.replace("host=https%3A", "host=http%3A"), frameUrl + "&host=https%3A%2F%2Fzeta-ai.io",
    frameUrl.replace("zeta-ai.io&", "zeta-ai.io%2Fprivate&"), frameUrl.replace("zeta-ai.io&", "user%40zeta-ai.io&")]) {
    assert.equal(Launcher.chatFrameUrl(value), null, String(value));
  }
});

test("all panels start closed and only the top document receives an external launcher", async () => {
  const top = setup(), child = setup({ child: true });
  assert.deepEqual(top.state.launcher, [true]);
  assert.deepEqual(child.state.launcher, [false]);
  assert.deepEqual(top.state.opens, [false]);
  assert.deepEqual(child.state.opens, [false]);
  assert.deepEqual(await child.controller.open(), { ok: false });
  assert.equal(child.state.messages.length, 0);
});

test("external launcher opens the visible chat frame without opening an empty top panel", async () => {
  const ui = setup({ frames: [frame()] });
  assert.deepEqual(await ui.controller.open(), { ok: true });
  assert.deepEqual(ui.state.messages, [{ type: "ZETA_PROBE_OPEN_CHAT", frameUrl }]);
  assert.ok(ui.state.opens.every(value => value === false));
  assert.deepEqual(ui.state.notices, []);
  const before = ui.state.opens.length;
  ui.controller.sync(); ui.controller.sync();
  assert.equal(ui.state.opens.length, before);
});

test("a public profile with no chat frame opens its own top-level diagnostics", async () => {
  const ui = setup({ href: profileUrl });
  await ui.controller.open();
  assert.equal(ui.state.opens.at(-1), true);
  assert.equal(ui.state.messages.length, 0);
  ui.state.frames = [frame()]; ui.win.location.href = roomUrl; ui.controller.sync();
  assert.equal(ui.state.opens.at(-1), false);
  await ui.controller.open();
  assert.equal(ui.state.messages.length, 1);
  ui.state.frames = []; ui.win.location.href = profileUrl; ui.controller.sync();
  await ui.controller.open();
  assert.equal(ui.state.opens.at(-1), true);
  assert.equal(ui.state.messages.length, 1);
});

test("hidden, detached, offscreen and unrelated frames cannot be selected", async () => {
  const ui = setup({ frames: [frame("https://ads.example/"), frame(frameUrl, { isConnected: false }),
    frame(frameUrl, { getClientRects: () => [] }), frame(frameUrl, { style: { display: "none" } }),
    frame(frameUrl, { style: { visibility: "hidden" } }), frame(frameUrl, { style: { opacity: "0" } }),
    frame(frameUrl, { getBoundingClientRect: () => ({ top: 1200, left: 0, bottom: 1500, right: 500, width: 500, height: 300 }) }), frame()] });
  await ui.controller.open();
  assert.equal(ui.state.messages.length, 1);
  assert.ok(ui.state.opens.every(value => !value));
});

test("multiple visible chat frames produce a clear local warning instead of opening both", async () => {
  const ui = setup({ frames: [frame(), frame(frameUrl.replace("run=example", "run=another"))] });
  assert.equal((await ui.controller.open()).ok, false);
  assert.equal(ui.state.messages.length, 0);
  assert.equal(ui.state.opens.at(-1), true);
  assert.match(ui.state.notices[0], /여러 개/);
});

test("duplicate clicks share one bounded request and connection failure is visible", async () => {
  const request = deferred();
  const ui = setup({ frames: [frame()], send: () => request.promise });
  const first = ui.controller.open(), second = ui.controller.open();
  assert.equal(first, second);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(ui.state.messages.length, 1);
  request.resolve({ ok: false, error: "private provider information" });
  assert.equal((await first).ok, false);
  assert.equal(ui.state.opens.at(-1), true);
  assert.match(ui.state.notices[0], /연결되지/);
  assert.equal(ui.state.notices[0].includes("private"), false);
});

test("timeout releases the request lock and late success cannot alter the visible panel", async () => {
  const request = deferred(); let first = true;
  const ui = setup({ frames: [frame()], timeoutMs: 10,
    send: () => { if (first) { first = false; return request.promise; } return Promise.resolve({ ok: true }); } });
  assert.equal((await ui.controller.open()).ok, false);
  assert.match(ui.state.notices[0], /응답을 받지/);
  const opens = ui.state.opens.length;
  request.resolve({ ok: true }); await Promise.resolve(); await Promise.resolve();
  assert.equal(ui.state.opens.length, opens);
  assert.equal((await ui.controller.open()).ok, true);
  assert.equal(ui.state.messages.length, 2);
});

test("route changes and removed, replaced or navigated frames invalidate delayed replies", async () => {
  for (const mutate of [ui => { ui.win.location.href = profileUrl; }, ui => { ui.state.frames = []; },
    ui => { ui.state.frames = [frame()]; }, ui => { ui.state.frames[0].src = frameUrl.replace("run=example", "run=new"); }]) {
    const request = deferred(), ui = setup({ frames: [frame()], send: () => request.promise });
    const pending = ui.controller.open(); await Promise.resolve(); await Promise.resolve();
    mutate(ui); ui.controller.sync();
    request.resolve({ ok: false });
    assert.deepEqual(await pending, { ok: false, stale: true });
    assert.equal(ui.state.opens.at(-1), false);
    assert.equal(ui.state.notices.length, 0);
  }
});

test("a route change before dispatch prevents even a stale open request", async () => {
  const ui = setup({ frames: [frame()] });
  const pending = ui.controller.open();
  ui.win.location.href = profileUrl; ui.controller.sync();
  assert.deepEqual(await pending, { ok: false, stale: true });
  assert.equal(ui.state.messages.length, 0);
});

test("leaving and returning to the same route does not revive an older request", async () => {
  const request = deferred(), ui = setup({ frames: [frame()], send: () => request.promise });
  const pending = ui.controller.open(); await Promise.resolve(); await Promise.resolve();
  ui.win.location.href = profileUrl; ui.controller.sync();
  ui.win.location.href = roomUrl; ui.controller.sync();
  request.resolve({ ok: false });
  assert.deepEqual(await pending, { ok: false, stale: true });
  assert.equal(ui.state.notices.length, 0);
});

test("only our extension can open a matching child document and generic open is top-only", async () => {
  const ui = setup({ child: true });
  const message = { type: "ZETA_PROBE_OPEN_CHAT_FRAME", frameUrl };
  assert.equal(ui.controller.receive(message, { id: "foreign" }), null);
  assert.equal(ui.controller.receive({ ...message, frameUrl: frameUrl.replace("run=example", "run=other") }, { id: extensionId }), null);
  assert.equal(ui.controller.receive({ ...message, frameUrl: "https://evil.example" }, { id: extensionId }), null);
  assert.equal(ui.controller.receive({ type: "ZETA_PROBE_OPEN" }, { id: extensionId }), null);
  assert.deepEqual(await ui.controller.receive(message, { id: extensionId }), { ok: true });
  assert.equal(ui.state.opens.at(-1), true);
  assert.deepEqual(ui.state.launcher, [false]);
  const top = setup({ href: profileUrl });
  assert.equal(top.controller.receive(message, { id: extensionId }), null);
  assert.deepEqual(await top.controller.receive({ type: "ZETA_PROBE_OPEN" }, { id: extensionId }), { ok: true });
  assert.equal(top.state.opens.at(-1), true);
});

test("repeated external clicks toggle the child panel's actual state and popup open stays idempotent", async () => {
  const child = setup({ child: true });
  const top = setup({ frames: [frame()], send: message => child.controller.receive({
    type: message.type === "ZETA_PROBE_TOGGLE_CHAT" ? "ZETA_PROBE_TOGGLE_CHAT_FRAME" : "ZETA_PROBE_OPEN_CHAT_FRAME",
    frameUrl: message.frameUrl
  }, { id: extensionId }) });
  for (const expected of [true, false, true]) {
    assert.deepEqual(await top.controller.toggle(), { ok: true });
    assert.equal(child.state.open, expected);
    assert.equal(top.state.open, false);
  }
  child.panel.setOpen(false); // The panel's own fold button does not notify the parent.
  await top.controller.toggle();
  assert.equal(child.state.open, true);
  await top.controller.receive({ type: "ZETA_PROBE_OPEN" }, { id: extensionId });
  await top.controller.receive({ type: "ZETA_PROBE_OPEN" }, { id: extensionId });
  assert.equal(child.state.open, true);
  assert.deepEqual(top.state.messages.map(message => message.type), [
    "ZETA_PROBE_TOGGLE_CHAT", "ZETA_PROBE_TOGGLE_CHAT", "ZETA_PROBE_TOGGLE_CHAT", "ZETA_PROBE_TOGGLE_CHAT",
    "ZETA_PROBE_OPEN_CHAT", "ZETA_PROBE_OPEN_CHAT"
  ]);
  assert.deepEqual(child.state.launcher, [false]);
});

test("profile panels and connection warning panels fold without sending another frame request", async () => {
  const profile = setup({ href: profileUrl });
  for (const expected of [true, false, true]) {
    await profile.controller.toggle(); assert.equal(profile.state.open, expected);
  }
  assert.equal(profile.state.messages.length, 0);
  const failed = setup({ frames: [frame()], send: async () => ({ ok: false }) });
  assert.equal((await failed.controller.toggle()).ok, false);
  assert.equal(failed.state.open, true);
  assert.equal((await failed.controller.toggle()).ok, true);
  assert.equal(failed.state.open, false);
  assert.equal(failed.state.messages.length, 1);
  const ambiguous = setup({ frames: [frame(), frame(frameUrl.replace("run=example", "run=other"))] });
  await ambiguous.controller.toggle(); assert.equal(ambiguous.state.open, true);
  await ambiguous.controller.toggle(); assert.equal(ambiguous.state.open, false);
  assert.equal(ambiguous.state.messages.length, 0);
});

test("rapid repeated toggle clicks share one pending request and stale responses cannot reopen a local panel", async () => {
  const pending = deferred();
  const ui = setup({ frames: [frame()], send: () => pending.promise });
  const first = ui.controller.toggle(), second = ui.controller.toggle();
  assert.equal(first, second);
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(ui.state.messages, [{ type: "ZETA_PROBE_TOGGLE_CHAT", frameUrl }]);
  ui.win.location.href = profileUrl; ui.controller.sync();
  pending.resolve({ ok: false });
  assert.deepEqual(await first, { ok: false, stale: true });
  assert.equal(ui.state.open, false); assert.equal(ui.state.notices.length, 0);
});

test("toggle commands are limited to the matching child frame and our extension", async () => {
  const child = setup({ child: true }), top = setup();
  const message = { type: "ZETA_PROBE_TOGGLE_CHAT_FRAME", frameUrl };
  assert.deepEqual(await child.controller.toggle(), { ok: false });
  assert.equal(child.controller.receive(message, { id: "foreign" }), null);
  assert.equal(child.controller.receive({ ...message, frameUrl: frameUrl.replace("run=example", "run=other") }, { id: extensionId }), null);
  assert.equal(top.controller.receive(message, { id: extensionId }), null);
  assert.equal(child.state.open, false); assert.equal(child.state.messages.length, 0);
  await child.controller.receive(message, { id: extensionId }); assert.equal(child.state.open, true);
  await child.controller.receive(message, { id: extensionId }); assert.equal(child.state.open, false);
});
