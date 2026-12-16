"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { createVault } = require("../extension/src/privacy-vault.js");
const Draft = require("../extension/src/character-draft-store.js");
const Context = require("../extension/src/character-context-store.js");
const { STORAGE_KEY: handoff } = require("../extension/src/character-import-service.js");
const current = Draft.STORAGE_KEY, previous = Draft.PREVIOUS_KEY, cache = Context.STORAGE_KEY;
const consent = "zcaConsentV1", meta = "zcaVaultV1", sessionKey = "zcaVaultSessionV1";
const password = "테스트 보관함 암호 123";
const text = "기억할 긴 원문 🔐\n".repeat(1000);
const record = { schemaVersion: 1, snapshot: { text }, savedAt: 300, revision: 1 };

function area(data = {}) {
  return {
    data, reads: [], access: null,
    async setAccessLevel({ accessLevel }) { this.access = accessLevel; },
    async getBytesInUse(keys) { return keys.some(k => k in data) ? 100 : 0; },
    async get(keys) {
      const list = [keys].flat();
      this.reads.push(...list);
      return Object.fromEntries(list.filter(k => k in data).map(k => [k, structuredClone(data[k])]));
    },
    async set(values) { Object.assign(data, structuredClone(values)); },
    async remove(keys) { for (const key of [keys].flat()) delete data[key]; }
  };
}

function fixture(initial = {}) {
  const storage = { local: area(initial), session: area() };
  const devices = new Map();
  const deviceKeys = {
    async put(id, key) { devices.set(id, structuredClone(key)); },
    async get(id) { return structuredClone(devices.get(id)); },
    async remove(id) { devices.delete(id); }
  };
  let tail = Promise.resolve();
  const locks = { request(name, options, run) {
    assert.equal(name, "zca-vault-1");
    assert.equal(options.mode, "exclusive");
    const result = tail.then(run); tail = result.catch(() => {}); return result;
  } };
  const open = () => createVault({ storage, crypto: webcrypto, locks, deviceKeys });
  return { ...storage, open, vault: open(), devices, deviceKeys };
}

test("consent gates setup, legacy data reads, writes, cache removal and handoff", async () => {
  const f = fixture({ [current]: record });
  assert.deepEqual(await f.vault.state(), { consented: false, configured: false, unlocked: false, legacy: false });
  assert.equal(f.local.access, "TRUSTED_CONTEXTS");
  assert.equal(f.session.access, "TRUSTED_CONTEXTS");
  for (const action of [() => f.vault.setup(password), () => f.vault.unlock(password),
    () => f.vault.area.get(current), () => f.vault.area.set({ [current]: record }),
    () => f.vault.area.remove(cache), () => f.vault.sessionArea.get(handoff)]) {
    await assert.rejects(action, { code: "CONSENT" });
  }
  assert.ok(f.local.reads.every(k => k === meta || k === consent));
  f.local.data[consent] = true;
  assert.equal((await f.vault.state()).legacy, true);
  await assert.rejects(f.vault.setup("1234567"), { code: "LENGTH" });
  assert.deepEqual(f.local.data[current], record);
  assert.equal(f.local.data[meta], undefined);
});

const eight = "새암호!567🔐"; // Eight Unicode code points, nine UTF-16 units.
const savedRecords = {
  [current]: { ...record, snapshot: { design: { responseText: "저장된 추천 JSON" } } },
  [previous]: { ...record, snapshot: { name: "이전 인물 이름" } },
  [cache]: { schemaVersion: 1, context: { episode: "기존 에피소드" } }
};
const slots = Object.keys(savedRecords);
function assertProtected(f, ...secrets) {
  const stored = JSON.stringify([f.local.data, f.session.data]).toLowerCase();
  for (const value of [...secrets, "저장된 추천 JSON", "이전 인물 이름", "기존 에피소드"]) {
    assert.ok(!stored.includes(value.toLowerCase()), "plaintext must not be persisted");
  }
  const key = f.session.data[sessionKey]?.key;
  if (key) assert.ok(!JSON.stringify(f.local.data).includes(key), "session key must not be persisted locally");
}

async function assertDevice(f, expected = savedRecords) {
  const page = f.open(), state = await page.state();
  assert.equal(state.consented, true);
  assert.equal(state.configured, true);
  assert.equal(state.device, true);
  assert.equal(state.unlocked, true);
  assert.equal(f.devices.size, 1);
  const [key] = f.devices.values();
  assert.equal(key.algorithm.name, "AES-GCM");
  assert.equal(key.algorithm.length, 256);
  assert.equal(key.extractable, false);
  await assert.rejects(webcrypto.subtle.exportKey("raw", key));
  assert.equal(f.session.data[sessionKey]?.key, undefined);
  assert.equal(f.local.data[sessionKey], undefined);
  assert.ok(!f.local.data[meta].recovery);
  assert.deepEqual(await page.area.get(slots), expected);
  assertProtected(f);
}

test("device mode uses existing extension permissions and no new host access", () => {
  const manifest = require("../extension/manifest.json");
  assert.deepEqual([...manifest.permissions].sort(), ["downloads", "storage"]);
  for (const field of ["optional_permissions", "host_permissions", "optional_host_permissions"]) {
    assert.deepEqual(manifest[field] ?? [], []);
  }
  assert.deepEqual([...new Set(manifest.content_scripts.flatMap(script => script.matches))].sort(),
    ["https://*.zeta-ai.io/*", "https://frame.pingpong.ai/*", "https://zeta-ai.io/*"]);
});

test("device setup requires consent, migrates legacy records and survives restart, withdrawal and renewed consent", async () => {
  const f = fixture({ ...savedRecords, unrelated: "keep" });
  await assert.rejects(f.vault.setupDevice(), { code: "CONSENT" });
  assert.equal(f.devices.size, 0);
  assert.deepEqual(f.local.data, { ...savedRecords, unrelated: "keep" });
  f.local.data[consent] = true;
  await f.vault.setupDevice();
  await assertDevice(f);
  const [id] = f.devices.keys();
  await f.session.remove(Object.keys(f.session.data));
  await assertDevice(f);
  await f.open().withdraw();
  assert.equal((await f.vault.state()).unlocked, false);
  await assert.rejects(f.vault.area.get(current), { code: "CONSENT" });
  await assert.rejects(f.vault.enablePassword(eight), { code: "CONSENT" });
  assert.ok(f.devices.has(id));
  f.local.data[consent] = true;
  await assertDevice(f);
  await f.open().erase();
  assert.equal(f.devices.size, 0);
  assert.deepEqual(f.local.data, { unrelated: "keep" });
});

test("password removal authenticates, re-encrypts the temporary handoff and revokes recovery across both mode changes", async () => {
  const f = fixture({ [consent]: true, ...savedRecords });
  await f.vault.setup(password);
  const { code } = await f.vault.issueRecovery(password);
  const transfer = { [handoff]: { schemaVersion: 1, entries: { active: "기존 에피소드" } } };
  await f.vault.sessionArea.set(transfer);
  const oldKey = f.session.data[sessionKey].key;
  const oldLocal = structuredClone(f.local.data), oldSession = structuredClone(f.session.data);
  await assert.rejects(f.open().disablePassword(password + "!"), { code: "PASSWORD" });
  assert.deepEqual(f.local.data, oldLocal);
  assert.deepEqual(f.session.data, oldSession);
  assert.equal(f.devices.size, 0);
  await f.open().disablePassword(password);
  await assertDevice(f);
  assertProtected(f, password, code, oldKey);
  assert.deepEqual(await f.vault.sessionArea.get(handoff), transfer);
  assert.notDeepEqual(f.session.data[handoff], oldSession[handoff]);
  const deviceTransfer = structuredClone(f.session.data[handoff]);
  await assert.rejects(f.vault.enablePassword("1234567"), { code: "LENGTH" });
  await assertDevice(f);
  await f.vault.enablePassword(eight);
  assert.equal(f.devices.size, 0);
  assert.equal((await f.open().state()).unlocked, true);
  assert.notDeepEqual(f.session.data[handoff], deviceTransfer);
  assert.deepEqual(await f.open().sessionArea.get(handoff), transfer);
  assertProtected(f, password, code, oldKey, eight);
  await f.open().lock();
  await assert.rejects(f.open().recover(code, password), { code: "RECOVERY" });
  await assert.rejects(f.open().unlock(password), { code: "PASSWORD" });
  await f.open().unlock(eight);
  assert.deepEqual(await f.vault.area.get(slots), savedRecords);
});

test("setup and mode changes cannot replace a locked password vault, including after withdrawal", async () => {
  const f = fixture({ [consent]: true, ...savedRecords });
  await f.vault.setup(password);
  const original = structuredClone(f.local.data);
  await f.vault.lock();
  await assert.rejects(f.open().setupDevice());
  await f.open().withdraw();
  await assert.rejects(f.vault.setupDevice(), { code: "CONSENT" });
  f.local.data[consent] = true;
  await assert.rejects(f.open().setupDevice());
  await assert.rejects(f.open().disablePassword(password));
  await assert.rejects(f.open().enablePassword(eight));
  assert.deepEqual(f.local.data, original);
  assert.equal(f.devices.size, 0);
  await f.open().unlock(password);
  assert.deepEqual(await f.vault.area.get(slots), savedRecords);
});

test("missing and mismatched device keys cannot unlock, overwrite or silently recreate the vault", async () => {
  const f = fixture({ [consent]: true, ...savedRecords });
  await f.vault.setupDevice();
  const original = structuredClone(f.local.data);
  const [[id, key]] = f.devices;
  f.devices.delete(id);
  for (const mismatch of [false, true]) {
    if (mismatch) f.devices.set(id, await webcrypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    const page = f.open();
    assert.equal((await page.state()).unlocked, false);
    await assert.rejects(page.area.get(current));
    await assert.rejects(page.area.set({ [current]: record }));
    await assert.rejects(page.area.remove(cache));
    await assert.rejects(page.setupDevice());
    await assert.rejects(page.setup(password));
    await assert.rejects(page.enablePassword(eight));
    assert.deepEqual(f.local.data, original);
    assert.equal(f.devices.size, mismatch ? 1 : 0);
  }
  f.devices.set(id, key);
  await assertDevice(f);
});

test("concurrent setup and mode changes cannot replace the winning credential or lose a queued save", async () => {
  const f = fixture({ [consent]: true, ...savedRecords });
  const [setup, staleSetup] = await Promise.allSettled([
    f.open().setupDevice(), f.vault.setup(password)
  ]);
  assert.equal(setup.status, "fulfilled");
  assert.equal(staleSetup.status, "rejected");
  await assertDevice(f);
  const latest = { ...savedRecords[current], revision: 51 };
  const [save, enable, staleEnable] = await Promise.allSettled([
    f.vault.area.set({ [current]: latest }), f.open().enablePassword(eight), f.open().enablePassword(password)
  ]);
  assert.equal(save.status, "fulfilled");
  assert.equal(enable.status, "fulfilled");
  assert.equal(staleEnable.status, "rejected");
  assert.equal(f.devices.size, 0);
  await f.vault.lock();
  await assert.rejects(f.open().unlock(password), { code: "PASSWORD" });
  await f.open().unlock(eight);
  assert.deepEqual(await f.vault.area.get(slots), { ...savedRecords, [current]: latest });
});

test("failed device setup does not strand keys or damage legacy drafts", async () => {
  const initial = { [consent]: true, ...savedRecords };
  const f = fixture({ ...initial });
  const put = f.deviceKeys.put;
  f.deviceKeys.put = async () => { throw new Error("device storage unavailable"); };
  await assert.rejects(f.vault.setupDevice());
  assert.deepEqual(f.local.data, initial);
  f.deviceKeys.put = put;
  f.local.set = async () => { throw new Error("local quota"); };
  await assert.rejects(f.open().setupDevice());
  assert.equal(f.devices.size, 0);
  assert.deepEqual(f.local.data, initial);
  assert.deepEqual(f.session.data, {});
});

test("corruption and local quota failures preserve the original vault and its usable credential in both modes", async () => {
  for (const device of [false, true]) {
    const f = fixture({ [consent]: true, ...savedRecords });
    if (device) await f.vault.setupDevice();
    else await f.vault.setup(password);
    const convert = () => device ? f.open().enablePassword(eight) : f.open().disablePassword(password);
    const original = structuredClone(f.local.data);
    f.local.data[cache] = structuredClone(f.local.data[previous]);
    const damaged = structuredClone(f.local.data);
    await assert.rejects(convert());
    assert.deepEqual(f.local.data, damaged);
    f.local.data[cache] = structuredClone(original[cache]);
    const write = f.local.set;
    f.local.set = async () => { throw new Error("local quota"); };
    await assert.rejects(convert());
    f.local.set = write;
    assert.deepEqual(f.local.data, original);
    assert.equal(f.devices.size, device ? 1 : 0);
    if (device) await assertDevice(f);
    else {
      await f.vault.lock();
      await f.open().unlock(password);
      assert.deepEqual(await f.vault.area.get(slots), savedRecords);
    }
  }
});

test("minimum length is eight Unicode code points for new and reopened vaults", async () => {
  const f = fixture({ [consent]: true, [current]: record });
  await assert.rejects(f.vault.setup("가나다라마바🔐"), { code: "LENGTH" });
  await assert.rejects(f.vault.setup("x".repeat(1025)), { code: "LENGTH" });
  assert.deepEqual(f.local.data[current], record);
  await f.vault.setup(eight);
  await f.vault.lock();
  await f.open().unlock(eight);
  assert.deepEqual(await f.vault.area.get(current), { [current]: record });
  assertProtected(f, eight);
});

test("recovery requires consent, a locked vault and the latest issued code; rotates the password only once", async () => {
  const f = fixture({ [consent]: true, ...savedRecords, unrelated: "keep" });
  await f.vault.setup(password);
  const page = f.open();
  await assert.rejects(page.issueRecovery(password + "!"), { code: "PASSWORD" });
  assert.ok(!f.local.data[meta].recovery);
  const { code: oldCode } = await f.vault.issueRecovery(password);
  const { code } = await page.issueRecovery(password);
  assert.match(code, /^(?:[0-9A-F]{4}-){7}[0-9A-F]{4}$/);
  assert.notEqual(oldCode, code);
  assert.ok(f.local.data[meta].recovery);
  assertProtected(f, password, code, code.replaceAll("-", ""), oldCode, oldCode.replaceAll("-", ""));
  const before = structuredClone(f.local.data);
  const oldKey = f.session.data[sessionKey].key;
  await assert.rejects(page.recover(code, eight), { code: "CHANGED" });
  await f.vault.withdraw();
  await assert.rejects(page.recover(code, eight), { code: "CONSENT" });
  f.local.data[consent] = true;
  await assert.rejects(page.issueRecovery(password), { code: "LOCKED" });
  await assert.rejects(page.changePassword(password, eight), { code: "LOCKED" });
  await assert.rejects(page.recover(oldCode, eight), { code: "RECOVERY" });
  await assert.rejects(page.recover(code, "1234567"), { code: "LENGTH" });
  assert.deepEqual(f.local.data, before);
  assert.deepEqual(f.session.data, {});
  const compact = code.toLowerCase().replaceAll("-", "");
  const [winner, replay, staleSave] = await Promise.allSettled([
    page.recover(compact, eight), f.vault.recover(code, "otherpass"),
    f.open().area.set({ [current]: record })
  ]);
  assert.equal(winner.status, "fulfilled");
  assert.equal(replay.reason.code, "RECOVERY");
  assert.equal(staleSave.reason.code, "LOCKED");
  assert.equal((await page.state()).unlocked, false);
  assert.deepEqual(f.session.data, {});
  assert.ok(!f.local.data[meta].recovery);
  assert.equal(f.local.data.unrelated, "keep");
  assertProtected(f, password, code, compact, eight, oldKey);
  await assert.rejects(page.unlock(password), { code: "PASSWORD" });
  await f.open().unlock(eight);
  assert.deepEqual(await page.area.get(slots), savedRecords);
});

test("changing the password retains all data including a just-saved draft, and revokes the old password and code", async () => {
  const f = fixture({ [consent]: true, ...savedRecords });
  await f.vault.setup(password);
  const { code } = await f.vault.issueRecovery(password);
  const transfer = { schemaVersion: 1, entries: { active: "기존 에피소드" } };
  await f.vault.sessionArea.set({ [handoff]: transfer });
  const oldTransfer = structuredClone(f.session.data[handoff]);
  const before = structuredClone(f.local.data);
  await assert.rejects(f.vault.changePassword(password + "!", eight), { code: "PASSWORD" });
  await assert.rejects(f.vault.changePassword(password, "1234567"), { code: "LENGTH" });
  assert.deepEqual(f.local.data, before);
  const latest = { ...savedRecords[current], revision: 9 };
  const page = f.open();
  const [save, change, staleChange] = await Promise.allSettled([
    page.area.set({ [current]: latest }),
    f.vault.changePassword(password, "12345678"),
    f.open().changePassword(password, "otherpass")
  ]);
  assert.equal(save.status, "fulfilled");
  assert.equal(change.status, "fulfilled");
  assert.equal(staleChange.reason.code, "PASSWORD");
  assert.ok(!f.local.data[meta].recovery);
  assert.equal((await page.state()).unlocked, true);
  const expected = { ...savedRecords, [current]: latest };
  assert.deepEqual(await page.area.get(slots), expected);
  assert.notDeepEqual(f.session.data[handoff], oldTransfer);
  assert.deepEqual(await page.sessionArea.get(handoff), { [handoff]: transfer });
  assertProtected(f, code, password, "12345678");
  await page.lock();
  await assert.rejects(f.vault.recover(code, eight), { code: "RECOVERY" });
  await assert.rejects(f.open().unlock(password), { code: "PASSWORD" });
  await f.open().unlock("12345678");
  assert.deepEqual(await page.area.get(slots), expected);
});

test("destructive reset refuses stale confirmations, other active sessions and mistyped confirmation", async () => {
  const f = fixture({ [consent]: true, ...savedRecords, unrelated: "keep" });
  f.session.data.unrelated = "keep";
  await f.vault.setup(password);
  await f.vault.lock();
  const page = f.open();
  const first = await page.recoveryInfo();
  assert.equal(first.issued, false);
  await f.vault.unlock(password);
  await assert.rejects(page.resetLocked(first.marker, "초기화"), { code: "CHANGED" });
  await f.vault.issueRecovery(password);
  await f.vault.lock();
  const second = await page.recoveryInfo();
  assert.equal(second.issued, true);
  const before = structuredClone(f.local.data);
  await assert.rejects(page.resetLocked(first.marker, "초기화"), { code: "CHANGED" });
  await assert.rejects(page.resetLocked(second.marker, "취소"), { code: "CHANGED" });
  assert.deepEqual(f.local.data, before);
  await page.resetLocked(second.marker, "초기화");
  assert.deepEqual(f.local.data, { unrelated: "keep" });
  assert.deepEqual(f.session.data, { unrelated: "keep" });
  await assert.rejects(page.setup(eight), { code: "CONSENT" });
  f.local.data[consent] = true;
  await page.setup(eight);
  assert.deepEqual(await page.area.get(slots), {});
});

test("session quota failure after a committed password change requires reopening with the new password", async () => {
  const f = fixture({ [consent]: true, ...savedRecords });
  await f.vault.setup(password);
  await f.vault.sessionArea.set({ [handoff]: record });
  const save = f.session.set;
  f.session.set = async () => { throw new Error("session quota"); };
  await assert.rejects(f.vault.changePassword(password, eight), { code: "REOPEN" });
  f.session.set = save;
  assert.deepEqual(f.session.data, {});
  assert.equal((await f.open().state()).unlocked, false);
  await assert.rejects(f.vault.unlock(password), { code: "PASSWORD" });
  await f.open().unlock(eight);
  assert.deepEqual(await f.vault.area.get(slots), savedRecords);
});

test("corruption and quota failure preserve the original records, password and unconsumed code", async () => {
  const f = fixture({ [consent]: true, ...savedRecords });
  await f.vault.setup(password);
  const { code } = await f.vault.issueRecovery(password);
  const snapshot = structuredClone(f.local.data);
  const write = f.local.set;
  for (const operation of [
    () => f.vault.changePassword(password, eight),
    () => f.open().recover(code, eight)
  ]) {
    f.local.data[cache] = structuredClone(f.local.data[previous]);
    const damaged = structuredClone(f.local.data);
    await assert.rejects(operation(), { code: "DATA" });
    assert.deepEqual(f.local.data, damaged);
    f.local.data[cache] = structuredClone(snapshot[cache]);
    f.local.set = async () => { throw new Error("quota"); };
    await assert.rejects(operation(), { code: "STORAGE" });
    assert.deepEqual(f.local.data, snapshot);
    f.local.set = write;
    await f.vault.lock();
  }
  await f.open().unlock(password);
  assert.deepEqual(await f.vault.area.get(slots), savedRecords);
  await f.vault.lock();
  await f.open().recover(code, eight);
  await f.open().unlock(eight);
  assert.deepEqual(await f.vault.area.get(slots), savedRecords);
});

test("AES-GCM migration preserves v1 payloads, protects both locations and survives browser restart", async () => {
  const f = fixture({ [consent]: true, [current]: record, [previous]: record, [cache]: record });
  await f.vault.setup(password);
  assert.deepEqual(await f.open().state(), { consented: true, configured: true, unlocked: true, legacy: false });
  assert.equal(Buffer.from(f.local.data[meta].salt, "base64").length, 16);
  const raw = f.session.data[sessionKey].key;
  assert.equal(Buffer.from(raw, "base64").length, 32);
  for (const slot of [current, previous, cache]) {
    assert.equal(f.local.data[slot].vault, 1);
    assert.equal(Buffer.from(f.local.data[slot].iv, "base64").length, 12);
    assert.deepEqual((await f.open().area.get(slot))[slot], record);
  }
  assert.notEqual(f.local.data[current].iv, f.local.data[previous].iv);
  const old = f.local.data[current].iv;
  await f.vault.area.set({ [current]: record });
  assert.notEqual(f.local.data[current].iv, old);
  const saved = JSON.stringify(f.local.data);
  assert.ok(!saved.includes(text.slice(0, 6)) && !saved.includes(password) && !saved.includes(raw));
  await f.vault.sessionArea.set({ [handoff]: { schemaVersion: 1, entries: { test: text } } });
  assert.equal((await f.open().sessionArea.get(handoff))[handoff].entries.test, text);
  assert.ok(!JSON.stringify(f.session.data).includes(text.slice(0, 6)));
  await f.session.remove(Object.keys(f.session.data));
  assert.equal((await f.open().state()).unlocked, false);
  await assert.rejects(f.vault.area.get(current), { code: "LOCKED" });
  await assert.rejects(f.vault.setup(password), { code: "EXISTS" });
  await assert.rejects(f.vault.unlock(password + "!"), { code: "PASSWORD" });
  assert.equal(JSON.stringify(f.local.data), saved);
  assert.deepEqual(f.session.data, {});
  await f.open().unlock(password);
  assert.deepEqual((await f.vault.area.get(previous))[previous], record);
});

test("tampered and swapped records cannot be decrypted or overwritten through a save", async () => {
  const f = fixture({ [consent]: true, [current]: record });
  await f.vault.setup(password);
  f.local.data[previous] = structuredClone(f.local.data[current]);
  await assert.rejects(f.vault.area.get(previous), { code: "DATA" });
  await assert.rejects(f.vault.area.set({ [previous]: record }), { code: "DATA" });
  const bytes = Buffer.from(f.local.data[current].data, "base64");
  bytes[0] ^= 1;
  f.local.data[current].data = bytes.toString("base64");
  await assert.rejects(f.vault.area.get(current), { code: "DATA" });
  f.local.data[current] = record;
  await assert.rejects(f.vault.area.get(current), { code: "DATA" });
  await assert.rejects(f.vault.area.get(sessionKey), { code: "DATA" });
  await assert.rejects(f.vault.sessionArea.set({ [consent]: record }), { code: "DATA" });
  f.session.data[sessionKey].key = Buffer.alloc(32).toString("base64");
  assert.equal((await f.vault.state()).unlocked, false);
});

test("failed migration does not remove plain drafts, initialize a partial vault or wrap orphaned ciphertext", async () => {
  const f = fixture({ [consent]: true, [current]: record });
  f.local.set = async () => { throw new Error("quota"); };
  await assert.rejects(f.vault.setup(password), { code: "STORAGE" });
  assert.deepEqual(f.local.data, { [consent]: true, [current]: record });
  assert.deepEqual(f.session.data, {});
  f.local.data[cache] = { vault: 1 };
  await assert.rejects(f.vault.setup(password), { code: "DATA" });
  assert.deepEqual(f.local.data[current], record);
});

test("locking, withdrawing and erasing serialize across callers without changing old unrelated memories", async () => {
  const f = fixture({ [consent]: true, [current]: record, [previous]: record, [cache]: record, unrelated: true });
  f.session.data.unrelated = true;
  await f.vault.setup(password);
  await f.vault.sessionArea.set({ [handoff]: record });
  await f.vault.lock();
  assert.deepEqual(f.session.data, { unrelated: true });
  assert.equal((await f.open().state()).consented, true);
  await f.open().unlock(password);
  await f.vault.sessionArea.set({ [handoff]: record });
  await f.vault.withdraw();
  assert.deepEqual(f.session.data, { unrelated: true });
  await assert.rejects(f.open().unlock(password), { code: "CONSENT" });
  assert.equal(f.local.data[current].vault, 1);
  f.local.data[consent] = true;
  await f.open().unlock(password);
  const [save, wipe, staleSave, staleHandoff] = await Promise.allSettled([
    f.vault.area.set({ [current]: record }), f.open().erase(), f.vault.area.set({ [current]: record }),
    f.open().sessionArea.set({ [handoff]: record })
  ]);
  assert.equal(save.status, "fulfilled"); assert.equal(wipe.status, "fulfilled");
  assert.equal(staleSave.reason.code, "CONSENT"); assert.equal(staleHandoff.reason.code, "CONSENT");
  assert.deepEqual(f.local.data, { unrelated: true }); assert.deepEqual(f.session.data, { unrelated: true });
});

test("real draft and cache defaults use encrypted storage and never fall back for an extension", async t => {
  const f = fixture({ [consent]: true });
  const old = { chrome: globalThis.chrome, vault: globalThis.ZetaPrivacyVault };
  t.after(() => { globalThis.chrome = old.chrome; globalThis.ZetaPrivacyVault = old.vault; });
  globalThis.chrome = { runtime: { id: "test" }, storage: f };
  globalThis.ZetaPrivacyVault = undefined;
  assert.throws(() => Draft.createStore());
  assert.throws(() => Context.createStore());
  globalThis.ZetaPrivacyVault = f.vault;
  await f.vault.setup(password);
  const source = { fields: { concept: text, character: "", worldbook: "" }, sources: [] };
  const cacheStore = Context.createStore();
  await cacheStore.save(source);
  const draft = {
    fields: { episode: "", concept: "설정", worldbook: "", character: "", recommendedProfile: "", target: "이름", appearance: "장발", scene: "", constraints: "" },
    traits: {}, context: { sources: [], profileImages: [], warnings: [], createdAt: null },
    recommendation: { present: false, values: { appearance: "", personality: "", ability: "" }, variant: 0, inputs: "", edited: false, rationale: "", warnings: "" },
    design: { count: 3, requestSeed: null, responseText: text, validatedText: "", selectedId: "", drafts: [], applied: null },
    generated: { text: "", inputs: "" }, imagePrompt: "", workflow: "prompt",
    profileDraft: { name: "이름", description: "설명", visible: true }
  };
  const store = Draft.createStore();
  await store.save(draft, { expectedRevision: 0, previous: draft });
  assert.equal((await Draft.createStore().load()).snapshot.design.responseText, text);
  assert.equal((await store.loadPrevious()).snapshot.design.responseText, text);
  assert.equal((await cacheStore.load()).context.fields.concept, text);
  assert.ok(!JSON.stringify(f.local.data).includes(text.slice(0, 6)));
  await cacheStore.clear();
  assert.equal(await cacheStore.load(), null);
  assert.equal((await store.load()).revision, 1);
});
