"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Adapter = require("../extension/src/character-adapter.js");
const Prompts = require("../extension/src/character-screen-prompt.js");
const profile = "https://zeta-ai.io/ko/plots/example/profile";
const lorebook = "https://zeta-ai.io/ko/lorebooks/example";
function fixture({ frame = false, send } = {}) {
  const state = { reads: [], sends: [], listeners: new Set(), events: new Map(), mounts: 0, open: false, destroyed: false,
    source: { kind: "profile", sourceUrl: profile, fields: { concept: "왕국", worldbook: "", character: "기록관" }, warnings: [], lorebookUrls: [] } };
  const win = { location: { href: profile }, addEventListener(name, fn) { state.events.set(name, fn); }, removeEventListener(name) { state.events.delete(name); } };
  win.top = frame ? {} : win;
  const chromeApi = { runtime: { id: "own-extension", onMessage: {
    addListener(fn) { state.listeners.add(fn); }, removeListener(fn) { state.listeners.delete(fn); }
  }, async sendMessage(message) { state.sends.push(structuredClone(message)); return send ? send(message) : { ok: true, opened: true }; } } };
  Object.defineProperty(chromeApi, "storage", { get() { throw new Error("Page must not access storage"); } });
  const instance = Adapter.install({ doc: {}, win, chromeApi, prompts: Prompts,
    reader: { readDocument(_doc, url) { state.reads.push(url); return structuredClone(state.source); } },
    panels: { mount(callbacks) { state.mounts++; state.callbacks = callbacks; return {
      setOpen(value) { state.open = value; }, destroy() { state.destroyed = true; }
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

test("linked lorebook and profile image are handed to the prompt tab only after a user action", async () => {
  const f = fixture({ send: async message => message.type === "ZETA_CHARACTER_LOREBOOK_READ"
    ? { ok: true, sourceUrl: lorebook, fields: { worldbook: "마법 금지" }, warnings: [] } : { ok: true, opened: true } });
  f.state.source.lorebookUrls = [lorebook];
  f.state.source.profileImage = { url: "https://image.zeta-ai.io/profile-image/example/character/image.webp", sourceUrl: profile, label: "참고 이미지" };
  await f.state.callbacks.onImport();
  assert.deepEqual(f.state.sends.map(item => item.type), ["ZETA_CHARACTER_LOREBOOK_READ", "ZETA_CHARACTER_CONTEXT_OPEN"]);
  const context = f.state.sends.at(-1).context;
  assert.match(context.fields.worldbook, /마법 금지/);
  assert.equal(context.sources[1].url, lorebook);
  assert.deepEqual(context.profileImage, f.state.source.profileImage);
  await f.state.callbacks.onOpenOptions();
  assert.deepEqual(f.state.sends.at(-1), { type: "ZETA_IMAGE_SETTINGS_OPEN" });
});

test("navigation during a pending lorebook read prevents a stale handoff", async () => {
  let resolveLore;
  const f = fixture({ send: () => new Promise(resolve => { resolveLore = resolve; }) });
  f.state.source.lorebookUrls = [lorebook];
  const pending = f.state.callbacks.onImport();
  f.win.location.href = profile.replace("example", "another");
  resolveLore({ ok: true, sourceUrl: lorebook, fields: { worldbook: "규칙" }, warnings: [] });
  await assert.rejects(pending, /페이지|설정/);
  assert.equal(f.state.sends.some(item => item.type === "ZETA_CHARACTER_CONTEXT_OPEN"), false);
});

test("lorebook read contract and page lifecycle stay isolated from dialogue observation", async () => {
  const f = fixture();
  assert.equal((await f.dispatch({ type: "ZETA_CHARACTER_SCREEN_READ", kind: "lorebook" })).ok, false);
  f.win.location.href = lorebook;
  f.state.source = { kind: "lorebook", sourceUrl: lorebook, fields: { worldbook: "규칙" }, warnings: [], lorebookUrls: [] };
  assert.equal((await f.dispatch({ type: "ZETA_CHARACTER_SCREEN_READ", kind: "lorebook" })).fields.worldbook, "규칙");
  f.state.events.get("pagehide")({ persisted: true });
  assert.equal(f.state.destroyed, false);
  f.state.events.get("pagehide")({ persisted: false });
  assert.equal(f.state.destroyed, true);
  assert.equal(f.state.listeners.size, 0);
  await assert.rejects(f.instance.collect(), /연결이 종료/);
});
