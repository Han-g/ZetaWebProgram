"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Service = require("../extension/src/character-profile-service.js");
const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const sender = { id: extensionId, url: `chrome-extension://${extensionId}/options.html#character-context=example`, frameId: 0, tab: { id: 10, windowId: 1 } };
const draft = () => ({ name: "연우", description: "차분한 기록관\n외형: 은빛 머리" });
const editor = () => ({ documentToken: "document-token-1", revisionToken: "revision-token-1", name: "기존 이름", descriptionChars: 123, nameMaxLength: 20, descriptionMaxLength: 1000 });
function fixture(overrides = {}) {
  const state = { now: 1000, queries: [], sends: [], gets: [], tabs: [{ id: 10, windowId: 1 }, { id: 20, windowId: 1 }, { id: 30, windowId: 1 }], serial: 0 };
  const chromeApi = { runtime: { id: extensionId }, tabs: {
    async query(query) { state.queries.push(structuredClone(query)); if (overrides.query) return overrides.query(state); return structuredClone(state.tabs); },
    async get(tabId) { state.gets.push(tabId); return overrides.get ? overrides.get(tabId, state) : state.tabs.find(tab => tab.id === tabId); },
    async sendMessage(tabId, message, options) {
      state.sends.push({ tabId, message: structuredClone(message), options });
      if (overrides.sendMessage) return overrides.sendMessage(tabId, message, state);
      if (message.type === "ZETA_PROFILE_EDITOR_PROBE") {
        if (tabId !== 20) throw new Error("no receiving end");
        return { ok: true, editor: editor() };
      }
      return { ok: true, applied: true, saved: false };
    }
  } };
  Object.defineProperty(chromeApi, "storage", { get() { throw new Error("Profile transfer must not touch storage or keys"); } });
  const service = Service.createService({ chromeApi, now: () => state.now, randomUUID: () => `preview-token-${++state.serial}`,
    probeTimeoutMs: overrides.probeTimeoutMs ?? 100, fillTimeoutMs: overrides.fillTimeoutMs ?? 100,
    navigationTimeoutMs: overrides.navigationTimeoutMs ?? 100, navigationPollMs: overrides.navigationPollMs ?? 1 });
  const inspect = () => service.handle({ type: "ZETA_PROFILE_EDITOR_INSPECT" }, sender);
  const open = () => service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN" }, sender);
  const apply = (token, value = draft(), who = sender) => service.handle({ type: "ZETA_PROFILE_EDITOR_APPLY", token, confirmed: true, draft: value }, who);
  return { state, chromeApi, service, inspect, open, apply };
}

test("inspect discovers one editor without sending drafts and apply routes only to its captured document", async () => {
  const { state, inspect, apply } = fixture();
  const { target } = await inspect();
  assert.deepEqual(state.queries, [{ currentWindow: true }]);
  assert.deepEqual(state.sends.map(item => item.tabId), [20, 30]);
  assert.ok(state.sends.every(item => Object.keys(item.message).join() === "type" && item.options === undefined));
  assert.deepEqual(target, { token: "preview-token-1", tabId: 20, label: "열린 대화 프로필 · 기존 이름", name: "기존 이름", descriptionChars: 123, nameMaxLength: 20, descriptionMaxLength: 1000 });
  const input = draft(), pending = apply(target.token, input);
  input.description = "changed after submit";
  assert.deepEqual(await pending, { applied: true, saved: false });
  assert.deepEqual(state.sends.at(-1), { tabId: 20, options: undefined, message: { type: "ZETA_PROFILE_EDITOR_FILL",
    documentToken: "document-token-1", revisionToken: "revision-token-1", draft: draft() } });
  assert.deepEqual(state.gets, [20]);
  await assert.rejects(apply(target.token), { code: "EXPIRED" });
});

test("only the top-level extension options tab may inspect or apply", async () => {
  const { service, state } = fixture();
  for (const invalid of [{ ...sender, id: "foreign" }, { ...sender, frameId: 1 },
    { ...sender, url: "https://zeta-ai.io/ko/rooms/test" }, { ...sender, url: sender.url.replace("options.html", "popup.html") },
    { ...sender, url: `chrome-extension://${extensionId}/options.html?key=secret` }, { ...sender, tab: { id: 10 } },
    { ...sender, tab: { id: -1, windowId: 1 } }]) {
    await assert.rejects(service.handle({ type: "ZETA_PROFILE_EDITOR_INSPECT" }, invalid), { code: "SENDER" });
  }
  await assert.rejects(service.handle({ type: "ZETA_PROFILE_EDITOR_FILL" }, sender), { code: "SENDER" });
  assert.equal(state.queries.length, 0);
  assert.equal(state.sends.length, 0);
});

test("no editor, multiple editors and uncertain metadata never choose an arbitrary target", async () => {
  for (const [reply, code] of [
    [() => { throw new Error("no receiver"); }, "TARGET"],
    [() => ({ ok: true, editor: editor() }), "MULTIPLE"],
    [() => ({ ok: true, editor: { ...editor(), descriptionMaxLength: 1001 } }), "DISCOVERY"],
    [() => ({ ok: true, editor: { ...editor(), revisionToken: "" } }), "DISCOVERY"],
    [() => ({ ok: true, editor: { ...editor(), privateText: "must-not-expose" } }), "DISCOVERY"],
    [() => ({ ok: false, code: "MULTIPLE" }), "MULTIPLE"]
  ]) {
    const f = fixture({ sendMessage: reply });
    await assert.rejects(f.inspect(), { code });
    assert.ok(f.state.sends.every(item => item.message.type === "ZETA_PROFILE_EDITOR_PROBE"));
  }
});

test("query failure, changed window and a hung probe block discovery with bounded safe errors", async () => {
  const failed = fixture({ query: () => { throw new Error("private-page-secret"); } });
  try { await failed.inspect(); assert.fail("expected rejection"); }
  catch (error) { assert.equal(Service.safeError(error).code, "DISCOVERY"); assert.ok(!Service.safeError(error).message.includes("secret")); }
  const moved = fixture({ query: () => [{ id: 20, windowId: 2 }] });
  await assert.rejects(moved.inspect(), { code: "WINDOW" });
  assert.equal(moved.state.sends.length, 0);
  const hanging = fixture({ probeTimeoutMs: 5, sendMessage: () => new Promise(() => {}) });
  await assert.rejects(hanging.inspect(), { code: "DISCOVERY" });
});

test("preview tokens bind to their options tab and window, expire and are replaced by a new inspect", async () => {
  const f = fixture(), first = (await f.inspect()).target;
  await assert.rejects(f.apply(first.token, draft(), { ...sender, tab: { id: 11, windowId: 1 } }), { code: "EXPIRED" });
  await assert.rejects(f.apply(first.token, draft(), { ...sender, tab: { id: 10, windowId: 2 } }), { code: "EXPIRED" });
  const second = (await f.inspect()).target;
  await assert.rejects(f.apply(first.token), { code: "EXPIRED" });
  f.state.now += Service.TTL_MS;
  await assert.rejects(f.apply(second.token), { code: "EXPIRED" });
  assert.equal(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_EDITOR_FILL").length, 0);
});

test("invalid or over-limit drafts consume the preview but never reach a field write", async () => {
  for (const value of [{ name: "", description: "" }, { name: "가".repeat(21), description: "설명" },
    { name: "이름", description: "가".repeat(1001) }, { ...draft(), apiKey: "must-not-send" }, { name: 1, description: "설명" }]) {
    const f = fixture(), { target } = await f.inspect();
    await assert.rejects(f.apply(target.token, value));
    assert.equal(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_EDITOR_FILL").length, 0);
    await assert.rejects(f.apply(target.token), { code: "EXPIRED" });
  }
});

test("blank individual fields remain blank for the editor to preserve existing values", async () => {
  for (const value of [{ name: "", description: "새 설명" }, { name: "새 이름", description: "" }]) {
    const f = fixture(), { target } = await f.inspect();
    await f.apply(target.token, value);
    assert.deepEqual(f.state.sends.at(-1).message.draft, value);
  }
});

test("editor changes, closed or moved tabs and ambiguous fill replies cannot report a successful save", async () => {
  for (const response of [{ ok: false, code: "CHANGED", error: "private detail" }, { ok: true, applied: true, saved: true },
    { ok: true, applied: false, saved: false }, undefined]) {
    const f = fixture({ sendMessage: (tabId, message) => message.type === "ZETA_PROFILE_EDITOR_PROBE"
      ? (tabId === 20 ? { ok: true, editor: editor() } : undefined) : response });
    const { target } = await f.inspect();
    await assert.rejects(f.apply(target.token), error => ["CHANGED", "APPLY"].includes(error.code) && !Service.safeError(error).message.includes("private"));
  }
  for (const tab of [undefined, { id: 20, windowId: 2 }]) {
    const f = fixture({ get: () => tab }), { target } = await f.inspect();
    await assert.rejects(f.apply(target.token), { code: "WINDOW" });
    assert.ok(f.state.sends.every(item => item.message.type === "ZETA_PROFILE_EDITOR_PROBE"));
  }
});

test("duplicate actions are blocked and a delayed or missing fill acknowledgement is never retried", async () => {
  let release;
  const f = fixture({ fillTimeoutMs: 10, sendMessage: (tabId, message) => message.type === "ZETA_PROFILE_EDITOR_PROBE"
    ? (tabId === 20 ? { ok: true, editor: editor() } : undefined) : new Promise(resolve => { release = resolve; }) });
  const { target } = await f.inspect(), pending = f.apply(target.token);
  await assert.rejects(f.apply(target.token), { code: "BUSY" });
  await assert.rejects(f.inspect(), { code: "BUSY" });
  await assert.rejects(pending, { code: "APPLY" });
  release({ ok: true, applied: true, saved: false });
  await assert.rejects(f.apply(target.token), { code: "EXPIRED" });
  assert.equal(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_EDITOR_FILL").length, 1);
});

const navigation = (kind = "open-menu", action = kind) => ({ documentToken: "navigation-document", actionToken: `action-token-${action}`, kind, label: kind });

test("open prefers an existing editor and does not navigate or write its fields", async () => {
  const f = fixture(), { target } = await f.open();
  assert.equal(target.tabId, 20);
  assert.ok(f.state.sends.every(item => item.message.type === "ZETA_PROFILE_EDITOR_PROBE"));
  assert.deepEqual(f.state.gets, [20]);
  assert.deepEqual(await f.apply(target.token), { applied: true, saved: false });
});

test("an existing editor from another work or an unknown room cannot receive a draft without confirmation", async () => {
  for (const sourcePlotId of [undefined, "work-a"]) {
    for (const destination of [{ plotId: "work-b" }, {}]) {
      for (const type of ["ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_OPEN"]) {
        const f = fixture({ sendMessage(tabId, message) {
          if (tabId !== 20) return;
          if (message.type === "ZETA_PROFILE_EDITOR_PROBE") return { ok: true, editor: { ...editor(), ...destination } };
          if (message.type === "ZETA_PROFILE_EDITOR_FILL") return { ok: true, applied: true, saved: false };
        } });
        f.state.tabs[1].index = 4;
        const { target } = await f.service.handle({ type, sourcePlotId }, sender);
        assert.equal(target.tabIndex, 4);
        assert.equal(target.plotId, destination.plotId);
        await assert.rejects(f.service.handle({ type: "ZETA_PROFILE_EDITOR_APPLY", token: target.token,
          sourcePlotId: "work-b", confirmed: "true", draft: draft() }, sender), { code: "CONFIRM" });
        await assert.rejects(f.apply(target.token), { code: "EXPIRED" });
        assert.ok(f.state.sends.every(item => !item.message.draft));
        const fresh = await f.service.handle({ type, sourcePlotId }, sender);
        assert.deepEqual(await f.apply(fresh.target.token), { applied: true, saved: false });
        assert.equal(f.state.sends.filter(item => item.message.draft).length, 1);
      }
    }
  }
});

test("the same plot can apply immediately, but tab reordering after preview blocks the fill", async () => {
  const f = fixture({ sendMessage(tabId, message) {
    if (tabId !== 20) return;
    if (message.type === "ZETA_PROFILE_EDITOR_PROBE") return { ok: true, editor: { ...editor(), plotId: "work-a" } };
    if (message.type === "ZETA_PROFILE_EDITOR_FILL") return { ok: true, applied: true, saved: false };
  } });
  f.state.tabs[1].index = 1;
  const open = () => f.service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN", sourcePlotId: "work-a" }, sender);
  const { target } = await open();
  assert.deepEqual(await f.service.handle({ type: "ZETA_PROFILE_EDITOR_APPLY", token: target.token, draft: draft() }, sender),
    { applied: true, saved: false });
  const second = await open();
  f.state.tabs[1].index = 3;
  await assert.rejects(f.apply(second.target.token), { code: "CHANGED" });
  assert.equal(f.state.sends.filter(item => item.message.draft).length, 1);
});

test("opening another plot stops before any navigation action or draft transmission", async () => {
  const f = fixture({ sendMessage(tabId, message) {
    if (tabId === 30 && message.type === "ZETA_PROFILE_NAV_PROBE") {
      return { ok: true, navigation: { ...navigation("enter-room"), plotId: "other" } };
    }
  } });
  await assert.rejects(f.service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN", sourcePlotId: "intended" }, sender), { code: "DIFFERENT" });
  assert.ok(f.state.sends.every(item => item.message.type.endsWith("_PROBE")));
});

test("open follows plot, menu, profiles and edit steps on the same tab before issuing a fill token", async () => {
  const kinds = ["enter-room", "open-menu", "open-profiles", "edit-profile"];
  let step = 0;
  const f = fixture({ sendMessage(tabId, message) {
    if (tabId !== 20) return undefined;
    if (message.type === "ZETA_PROFILE_EDITOR_PROBE") return step === kinds.length ? { ok: true, editor: editor() } : undefined;
    if (message.type === "ZETA_PROFILE_NAV_PROBE") return { ok: true, navigation: navigation(kinds[step]) };
    if (message.type === "ZETA_PROFILE_NAV_STEP") {
      assert.deepEqual(message, { type: "ZETA_PROFILE_NAV_STEP", documentToken: "navigation-document", actionToken: `action-token-${kinds[step]}` });
      step++;
      // Entering a room can unload the replying document after its click.
      if (step === 1) throw new Error("message channel closed during navigation");
      return { ok: true, navigated: true };
    }
    return { ok: true, applied: true, saved: false };
  } });
  const { target } = await f.open();
  assert.equal(step, 4);
  assert.equal(target.tabId, 20);
  assert.ok(f.state.gets.every(tabId => tabId === 20));
  assert.equal(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_NAV_STEP").length, 4);
  const probes = f.state.sends.filter(item => item.tabId === 20 && item.message.type === "ZETA_PROFILE_NAV_PROBE");
  assert.deepEqual(probes.map(item => item.message.beginOpen === true), [true, false, false, false]);
  assert.equal(f.state.sends.some(item => Object.hasOwn(item.message, "draft")), false);
  assert.deepEqual(await f.apply(target.token), { applied: true, saved: false });
});

test("a fresh open can reuse the initial chooser frame, then fill only its newly observed top-level editor", async () => {
  let attempt = 0, clicked = false, polls = 0;
  const f = fixture({ navigationTimeoutMs: 1000, sendMessage(tabId, message) {
    if (tabId !== 20) return;
    if (message.type === "ZETA_PROFILE_NAV_PROBE") {
      if (message.beginOpen === true) attempt++;
      return { ok: true, navigation: { ...navigation("edit-profile", attempt), documentToken: "chooser-frame" } };
    }
    if (message.type === "ZETA_PROFILE_NAV_STEP") {
      clicked = true;
      // The chooser remains attached while the top-level dialog mounts.
      if (attempt === 1) throw new Error("lost frame acknowledgement");
      return { ok: true, navigated: true };
    }
    if (message.type === "ZETA_PROFILE_EDITOR_PROBE" && clicked && ++polls >= 3) {
      return { ok: true, editor: { ...editor(), documentToken: "room-top", revisionToken: `editor-revision-${attempt}` } };
    }
    if (message.type === "ZETA_PROFILE_EDITOR_FILL") return { ok: true, applied: true, saved: false };
  } });
  const { target: cancelled } = await f.open();
  clicked = false; polls = 0; // User closed the editor without choosing or saving.
  const { target } = await f.open();
  const probes = f.state.sends.filter(item => item.tabId === 20 && item.message.type === "ZETA_PROFILE_NAV_PROBE");
  assert.equal(probes.length, 2);
  assert.ok(probes.every(item => item.message.beginOpen === true));
  const steps = f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_NAV_STEP");
  assert.deepEqual(steps.map(({ message }) => [message.documentToken, message.actionToken]),
    [["chooser-frame", "action-token-1"], ["chooser-frame", "action-token-2"]]);
  await assert.rejects(f.apply(cancelled.token), { code: "EXPIRED" });
  assert.ok(f.state.sends.every(item => !Object.hasOwn(item.message, "draft")));
  assert.deepEqual(await f.apply(target.token), { applied: true, saved: false });
  await assert.rejects(f.apply(target.token), { code: "EXPIRED" });
  assert.deepEqual(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_EDITOR_FILL"),
    [{ tabId: 20, options: undefined, message: { type: "ZETA_PROFILE_EDITOR_FILL",
      documentToken: "room-top", revisionToken: "editor-revision-2", draft: draft() } }]);
});

test("a long first scene can replace the scroll control while loading the chooser without another scroll", async () => {
  let probes = 0, opened = false;
  const actions = [];
  const f = fixture({ navigationTimeoutMs: 1000, sendMessage(tabId, message) {
    if (tabId !== 20) return;
    if (message.type === "ZETA_PROFILE_EDITOR_PROBE" && opened) return { ok: true, editor: editor() };
    if (message.type === "ZETA_PROFILE_NAV_PROBE") {
      const kind = ++probes < 4 ? "scroll-scene" : "edit-profile";
      return { ok: true, navigation: navigation(kind, probes) };
    }
    if (message.type === "ZETA_PROFILE_NAV_STEP") {
      actions.push(message.actionToken);
      if (probes === 1) throw new Error("lost scroll acknowledgement");
      opened = probes === 4;
      return { ok: true, navigated: true };
    }
  } });
  const { target } = await f.open();
  assert.equal(target.tabId, 20);
  assert.deepEqual(actions, ["action-token-1", "action-token-4"]);
});

test("missing editor after edit or add stops at read-only editor probes even if the chooser replaces its buttons", async () => {
  for (const kind of ["edit-profile", "add-profile"]) {
    let probes = 0;
    const f = fixture({ navigationTimeoutMs: 80, sendMessage(tabId, message) {
      if (tabId !== 20) return;
      if (message.type === "ZETA_PROFILE_NAV_PROBE") return { ok: true, navigation: navigation(kind, ++probes) };
      if (message.type === "ZETA_PROFILE_NAV_STEP") return { ok: true, navigated: true };
    } });
    await assert.rejects(f.open(), { code: "NAVIGATION" });
    assert.equal(probes, 1);
    const steps = f.state.sends.map(item => item.message.type);
    assert.equal(steps.filter(type => type === "ZETA_PROFILE_NAV_STEP").length, 1);
    const afterClick = steps.slice(steps.indexOf("ZETA_PROFILE_NAV_STEP") + 1);
    assert.ok(afterClick.length && afterClick.every(type => type === "ZETA_PROFILE_EDITOR_PROBE"));
  }
});

test("open refuses multiple navigation targets and malformed navigation metadata without clicking", async () => {
  for (const [metadata, code] of [
    [navigation(), "MULTIPLE"],
    [{ ...navigation(), actionToken: "bad" }, "DISCOVERY"],
    [{ ...navigation(), kind: "save-profile" }, "DISCOVERY"],
    [{ ...navigation(), label: "bad\nlabel" }, "DISCOVERY"],
    [{ ...navigation(), privateText: "must-not-expose" }, "DISCOVERY"]
  ]) {
    const f = fixture({ sendMessage: (_, message) => message.type === "ZETA_PROFILE_NAV_PROBE"
      ? { ok: true, navigation: metadata } : undefined });
    await assert.rejects(f.open(), { code });
    assert.equal(f.state.sends.some(item => item.message.type === "ZETA_PROFILE_NAV_STEP"), false);
  }
});

test("open times out without repeating a consumed action even when its acknowledgement is lost", async () => {
  const f = fixture({ navigationTimeoutMs: 25, sendMessage(tabId, message) {
    if (tabId !== 20) return undefined;
    if (message.type === "ZETA_PROFILE_NAV_PROBE") return { ok: true, navigation: navigation() };
    if (message.type === "ZETA_PROFILE_NAV_STEP") throw new Error("lost acknowledgement");
    return undefined;
  } });
  await assert.rejects(f.open(), { code: "NAVIGATION" });
  assert.equal(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_NAV_STEP").length, 1);
  assert.equal(f.state.sends.some(item => item.message.type === "ZETA_PROFILE_EDITOR_FILL"), false);
});

test("open remains bound to its original tab and stops when it closes or moves windows", async () => {
  for (const moved of [undefined, { id: 20, windowId: 2 }]) {
    let entered = false;
    const f = fixture({ get: () => entered ? moved : { id: 20, windowId: 1 }, sendMessage(tabId, message) {
      if (tabId !== 20) return undefined;
      if (message.type === "ZETA_PROFILE_NAV_PROBE") return { ok: true, navigation: navigation("enter-room") };
      if (message.type === "ZETA_PROFILE_NAV_STEP") { entered = true; return { ok: true, navigated: true }; }
      return undefined;
    } });
    await assert.rejects(f.open(), { code: "WINDOW" });
    assert.equal(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_NAV_STEP").length, 1);
  }
});

test("open does not fall through content ambiguity or changed navigation tokens", async () => {
  for (const code of ["MULTIPLE", "CHANGED", "TARGET"]) {
    const f = fixture({ sendMessage(tabId, message) {
      if (tabId !== 20) return undefined;
      if (message.type === "ZETA_PROFILE_NAV_PROBE") return { ok: true, navigation: navigation() };
      if (message.type === "ZETA_PROFILE_NAV_STEP") return { ok: false, code, error: "private-page-detail" };
      return undefined;
    } });
    await assert.rejects(f.open(), error => error.code === (code === "TARGET" ? "NAVIGATION" : code)
      && !Service.safeError(error).message.includes("private-page-detail"));
    assert.equal(f.state.sends.filter(item => item.message.type === "ZETA_PROFILE_NAV_STEP").length, 1);
  }
});

test("open is bounded with hung probes and rejects duplicate requests while navigating", async () => {
  const hanging = fixture({ navigationTimeoutMs: 10, probeTimeoutMs: 100, sendMessage: () => new Promise(() => {}) });
  const pending = hanging.open();
  await assert.rejects(hanging.open(), { code: "BUSY" });
  await assert.rejects(hanging.inspect(), { code: "BUSY" });
  await assert.rejects(pending, { code: "DISCOVERY" });
  assert.equal(hanging.state.sends.some(item => item.message.type === "ZETA_PROFILE_NAV_STEP"), false);
});

test("open ignores a caller-supplied target tab and accepts only the options page sender", async () => {
  const f = fixture();
  await assert.rejects(f.service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN" }, { ...sender, id: "foreign" }), { code: "SENDER" });
  const { target } = await f.service.handle({ type: "ZETA_PROFILE_EDITOR_OPEN", tabId: 99 }, sender);
  assert.equal(target.tabId, 20);
  assert.equal(f.state.sends.some(item => item.tabId === 99), false);
});
