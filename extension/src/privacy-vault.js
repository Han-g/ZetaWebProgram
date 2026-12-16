/* Extension pages and the service worker only. Never included in content scripts. */
"use strict";
(function (root, createVault) {
  if (typeof module === "object" && module.exports) module.exports = { createVault };
  else root.ZetaPrivacyVault = createVault();
})(globalThis, function createVault({
  storage = globalThis.chrome?.storage, crypto = globalThis.crypto, locks = globalThis.navigator?.locks,
  deviceKeys = null
} = {}) {
  const CONSENT = "zcaConsentV1", META = "zcaVaultV1", SESSION = "zcaVaultSessionV1";
  const HANDOFF = "zetaProbe.characterImport.v1";
  const RECORDS = ["zetaCharacter.workingDraft.v1", "zetaCharacter.previousDraft.v1", "zetaCharacter.referenceSource.v1"];
  const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { fatal: true });
  const ITERATIONS = 600000, MIN_LENGTH = 8;
  const errors = {
    CONSENT: "개인정보 처리 안내를 읽고 동의해 주세요.",
    LENGTH: `보관함 암호는 ${MIN_LENGTH}자 이상 1,024자 이하로 입력해 주세요.`,
    RECOVERY: "복구 코드를 확인해 주세요. 재발급하거나 암호를 바꾸기 전의 코드는 사용할 수 없습니다.",
    CHANGED: "보관함 상태가 바뀌었습니다. 현재 상태를 다시 확인해 주세요.",
    REOPEN: "새 암호로 저장했습니다. 창을 다시 열어 새 암호로 잠금을 해제하세요.",
    LOCKED: "보관함이 잠겼습니다. 확장 프로그램에서 잠금을 해제해 주세요.",
    EXISTS: "이미 설정한 보관함 암호로 잠금을 해제해 주세요.",
    PASSWORD: "암호가 일치하지 않거나 보관함 확인 정보가 손상되었습니다. 저장된 자료를 변경하지 않았습니다.",
    DATA: "저장된 자료의 무결성을 확인하지 못했습니다. 원본을 덮어쓰지 않았습니다.",
    STORAGE: "보관함을 사용할 수 없습니다. Chrome 저장 공간과 확장 프로그램 사용 상태를 확인해 주세요.",
    DEVICE: "이 프로필에서 자동 암호화 키를 확인하지 못했습니다. 저장 자료는 바꾸지 않았습니다. Chrome을 다시 열고 시도해 주세요.",
    TRANSFER: "자동 열기로 전환했습니다. 임시 전달 자료는 다시 불러와 주세요.",
    CLEANUP: "설정은 변경됐지만 사용이 끝난 기기 키를 정리하지 못했습니다. 확장을 다시 열어 주세요."
  };
  class VaultError extends Error {
    constructor(code) { super(errors[code]); this.name = "VaultError"; this.code = code; }
  }
  function fail(code) { throw new VaultError(code); }

  // IndexedDB structured-clones a CryptoKey without exporting its bytes.
  // Use one store per extension origin and finish writes before publishing IDs.
  function keyOperation(method, id, key) {
    return new Promise((resolve, reject) => {
      const req = globalThis.indexedDB.open("zca-keys", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("device");
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        try {
          const tx = method === "get" ? db.transaction("device", "readonly")
            : db.transaction("device", "readwrite", { durability: "strict" });
          const store = tx.objectStore("device");
          const op = method === "put" ? store.add(key, id) : method === "remove" ? store.delete(id) : store.get(id);
          tx.oncomplete = () => resolve(op.result);
          tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
        } catch (error) { reject(error); }
        finally { db.close(); }
      };
    });
  }
  deviceKeys ??= {
    put: (id, key) => keyOperation("put", id, key),
    get: id => keyOperation("get", id),
    remove: id => keyOperation("remove", id)
  };
  const automatic = metadata => metadata?.mode === "device";
  async function deviceKey(metadata) {
    try {
      const key = await deviceKeys.get(metadata.salt);
      if (key?.extractable !== false || key.algorithm?.name !== "AES-GCM" || key.algorithm.length !== 256) fail("DEVICE");
      await verify(key, metadata);
      return key;
    } catch { fail("DEVICE"); }
  }

  // Each operation reads the current consent, metadata and session key inside one
  // origin-wide lock. A queued auto-save cannot write after a reset or withdrawal.
  let tail = Promise.resolve(), trusted;
  function run(operation) {
    async function execute() {
      try {
        if (!storage?.local || !storage?.session) fail("STORAGE");
        trusted ??= Promise.all([storage.local, storage.session].map(
          area => area.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })
        )).catch(error => { trusted = null; throw error; });
        await trusted;
        return await operation();
      } catch (error) {
        if (error instanceof VaultError) throw error;
        fail("STORAGE");
      }
    }
    if (locks?.request) return locks.request("zca-vault-1", { mode: "exclusive" }, execute);
    // In-memory test stores without Web Locks.
    const result = tail.then(execute);
    tail = result.catch(() => {});
    return result;
  }

  function encode(bytes) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }
  function decode(value, length) {
    if (typeof value !== "string") fail("DATA");
    const text = atob(value);
    if ((length && text.length !== length) || btoa(text) !== value) fail("DATA");
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return bytes;
  }
  const random = length => crypto.getRandomValues(new Uint8Array(length));
  async function derive(password, salt) {
    if (typeof password !== "string" || [...password].length < MIN_LENGTH || [...password].length > 1024) fail("LENGTH");
    const bytes = encoder.encode(password);
    try {
      const input = await crypto.subtle.importKey("raw", bytes, "PBKDF2", false, ["deriveBits"]);
      const bits = await crypto.subtle.deriveBits({
        name: "PBKDF2", salt: decode(salt, 16), iterations: ITERATIONS, hash: "SHA-256"
      }, input, 256);
      return new Uint8Array(bits);
    } finally { bytes.fill(0); }
  }
  async function aes(raw) {
    return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  }
  function params(name, iv) {
    // Bind the authenticated ciphertext to both this schema and its storage slot.
    return { name: "AES-GCM", iv, tagLength: 128, additionalData: encoder.encode("zca/v1/" + name) };
  }
  async function seal(key, name, value) {
    const iv = random(12), bytes = encoder.encode(JSON.stringify(value));
    const data = await crypto.subtle.encrypt(params(name, iv), key, bytes);
    return { vault: 1, iv: encode(iv), data: encode(new Uint8Array(data)) };
  }
  async function open(key, name, value) {
    try {
      if (value?.vault !== 1) fail("DATA");
      const data = await crypto.subtle.decrypt(params(name, decode(value.iv, 12)), key, decode(value.data));
      return JSON.parse(decoder.decode(data));
    } catch { fail("DATA"); }
  }
  async function verify(key, metadata) {
    if (metadata?.version !== 1 || await open(key, META, metadata.check) !== metadata.salt) fail("DATA");
  }
  async function settings() {
    const result = await storage.local.get([CONSENT, META]);
    return { consented: result[CONSENT] === true, metadata: result[META] };
  }
  async function activeKey(current) {
    const { consented, metadata } = current || await settings();
    if (!consented) fail("CONSENT");
    if (automatic(metadata)) return deviceKey(metadata);
    const session = (await storage.session.get(SESSION))[SESSION];
    if (!metadata || !session || session.salt !== metadata.salt) fail("LOCKED");
    let raw;
    try {
      raw = decode(session.key, 32);
      const key = await aes(raw);
      await verify(key, metadata);
      return key;
    } catch { fail("LOCKED"); }
    finally { raw?.fill(0); }
  }
  async function state() {
    const current = await settings();
    const result = { consented: current.consented, configured: current.metadata !== undefined, unlocked: false, legacy: false };
    if (automatic(current.metadata)) result.device = true;
    if (!result.consented) return result;
    if (!result.configured) {
      result.legacy = (await storage.local.getBytesInUse(RECORDS)) > 0;
    } else {
      try { await activeKey(current); result.unlocked = true; }
      catch (error) {
        if (error.code === "DEVICE") result.deviceError = error.message;
        else if (error.code !== "LOCKED") throw error;
      }
    }
    return result;
  }
  async function lock() { await storage.session.remove([SESSION, HANDOFF]); }
  async function encryptedRecords(key, metadata, oldKey) {
    const existing = await storage.local.get(RECORDS);
    const records = { [META]: { ...metadata, check: await seal(key, META, metadata.salt) } };
    for (const name of RECORDS) {
      if (existing[name] === undefined) continue;
      const value = oldKey ? await open(oldKey, name, existing[name]) : existing[name];
      if (value?.schemaVersion !== 1 || Object.hasOwn(value, "vault")) fail("DATA");
      records[name] = await seal(key, name, value);
    }
    return records;
  }
  async function rewrapHandoff(oldKey, newKey) {
    const temp = (await storage.session.get(HANDOFF))[HANDOFF];
    return temp === undefined ? {} : { [HANDOFF]: await seal(newKey, HANDOFF, await open(oldKey, HANDOFF, temp)) };
  }
  async function useDevice(oldKey) {
    const salt = encode(random(16));
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const records = await encryptedRecords(key, { version: 1, mode: "device", salt }, oldKey);
    const transfer = oldKey ? await rewrapHandoff(oldKey, key) : {};
    await deviceKeys.put(salt, key);
    try {
      await deviceKey(records[META]); // verify the persisted clone before committing
      if (!oldKey) await lock();
      await storage.local.set(records);
    } catch (error) {
      await deviceKeys.remove(salt).catch(() => {});
      throw error;
    }
    if (oldKey) {
      try {
        // Replace the previous password session and any pending handoff together.
        await storage.session.set({ ...transfer, [SESSION]: { device: true, salt } });
      } catch {
        await lock().catch(() => {});
        fail("TRANSFER");
      }
    }
  }
  async function setupDevice() {
    const { consented, metadata } = await settings();
    if (!consented) fail("CONSENT");
    if (metadata !== undefined) fail("EXISTS");
    await useDevice(null);
  }
  async function enablePassword(password) {
    const current = await settings();
    if (!current.consented) fail("CONSENT");
    if (!automatic(current.metadata)) fail("CHANGED");
    await rekey(await activeKey(current), password, true, current.metadata.salt);
  }
  async function enter(password, creating) {
    const { consented, metadata } = await settings();
    if (!consented) fail("CONSENT");
    if (creating && metadata !== undefined) fail("EXISTS");
    if (automatic(metadata)) fail("CHANGED");
    if (!creating && (!metadata || metadata.version !== 1)) fail("DATA");
    const salt = creating ? encode(random(16)) : metadata.salt;
    const raw = await derive(password, salt);
    try {
      const key = await aes(raw);
      if (creating) {
        const records = await encryptedRecords(key, { version: 1, salt }, null);
        await lock();
        // Commit encrypted drafts, backup, cache and metadata together. No plain
        // intermediate copy or deletion on a quota failure.
        await storage.local.set(records);
      } else {
        try { await verify(key, metadata); } catch { fail("PASSWORD"); }
      }
      // This is Chrome's trusted, memory-only area, never storage.local or sync.
      await storage.session.set({ [SESSION]: { salt, key: encode(raw) } });
    } finally { raw.fill(0); }
  }

  // Authenticate independently of the cached session. An unattended unlocked
  // window alone must not be enough to issue a recovery credential or re-key.
  async function withPassword(password, operation) {
    const current = await settings();
    if (automatic(current.metadata)) fail("CHANGED");
    await activeKey(current);
    const { metadata } = current;
    const raw = await derive(password, metadata.salt);
    try {
      const key = await aes(raw);
      try { await verify(key, metadata); } catch { fail("PASSWORD"); }
      return await operation(metadata, key, raw);
    } finally { raw.fill(0); }
  }
  async function issueRecovery(password) {
    return withPassword(password, async (metadata, _key, raw) => {
      const entropy = random(16);
      const code = Array.from(entropy, byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
      entropy.fill(0);
      const salt = encode(random(16));
      const secret = await derive(code, salt);
      try {
        const wrapped = await seal(await aes(secret), "recovery/" + metadata.salt, encode(raw));
        await storage.local.set({ [META]: { ...metadata, recovery: { salt, wrapped } } });
        return { code: code.match(/.{4}/g).join("-"), receipt: wrapped.iv };
      } finally { secret.fill(0); }
    });
  }

  // Only use recovery on a still-locked vault. The marker ties destructive
  // confirmation to the exact vault (including a newly issued recovery code).
  async function lockedSettings() {
    const current = await settings();
    if (!current.consented) fail("CONSENT");
    if (!current.metadata || automatic(current.metadata)) fail("CHANGED");
    try { await activeKey(current); fail("CHANGED"); }
    catch (error) { if (error.code !== "LOCKED") throw error; }
    return current.metadata;
  }
  function resetMarker(meta) {
    return JSON.stringify([meta.salt, meta.check?.iv, meta.recovery?.wrapped?.iv]);
  }
  async function recoveryInfo() {
    const metadata = await lockedSettings();
    return { issued: !!metadata.recovery, marker: resetMarker(metadata) };
  }
  async function resetLocked(marker, confirmation) {
    const metadata = await lockedSettings();
    if (confirmation !== "초기화" || marker !== resetMarker(metadata)) fail("CHANGED");
    await erase();
  }
  async function recover(input, newPassword) {
    const metadata = await lockedSettings();
    const code = typeof input === "string" ? input.replace(/[\s-]/g, "").toUpperCase() : "";
    if (!metadata.recovery || !/^[0-9A-F]{32}$/.test(code)) fail("RECOVERY");
    let secret, raw, key;
    try {
      secret = await derive(code, metadata.recovery.salt);
      const wrapped = await open(await aes(secret), "recovery/" + metadata.salt, metadata.recovery.wrapped);
      raw = decode(wrapped, 32);
      key = await aes(raw);
      await verify(key, metadata);
    } catch { fail("RECOVERY"); }
    finally { secret?.fill(0); raw?.fill(0); }
    await rekey(key, newPassword, false);
  }

  // Authenticate every old record before replacing anything. A single local
  // write rotates the salt, the encrypted records and the check, consuming
  // any recovery credential. No plaintext staging or delete-then-create.
  async function rekey(oldKey, password, keepOpen, oldDeviceId) {
    const salt = encode(random(16)), raw = await derive(password, salt);
    try {
      const key = await aes(raw);
      const records = await encryptedRecords(key, { version: 1, salt }, oldKey);
      const session = {};
      if (keepOpen) {
        session[SESSION] = { salt, key: encode(raw) };
        Object.assign(session, await rewrapHandoff(oldKey, key));
      } else {
        await lock();
      }
      await storage.local.set(records);
      // Drop the old key only after the password-protected records committed.
      const removed = !oldDeviceId || await deviceKeys.remove(oldDeviceId).then(() => true, () => false);
      if (keepOpen) {
        try { await storage.session.set(session); }
        catch {
          // Even if cleanup fails, the previous session salt can no longer
          // authorize access to the committed vault.
          await lock().catch(() => {});
          fail("REOPEN");
        }
      }
      if (!removed) fail("CLEANUP");
    } finally { raw.fill(0); }
  }
  async function erase() {
    const { metadata } = await settings();
    await lock();
    await storage.local.remove([...RECORDS, META, CONSENT]);
    if (automatic(metadata)) await deviceKeys.remove(metadata.salt);
  }

  function restrictedArea(areaName, allowed) {
    function names(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      if (!list.length || list.some(name => !allowed.includes(name))) fail("DATA");
      return list;
    }
    return Object.freeze({
      get(keys) {
        return run(async () => {
          const key = await activeKey(), list = names(keys), out = {};
          const entries = await storage[areaName].get(list);
          for (const name of list) if (entries[name] !== undefined) out[name] = await open(key, name, entries[name]);
          return out;
        });
      },
      set(values) {
        return run(async () => {
          const key = await activeKey(), list = names(Object.keys(values)), encrypted = {};
          const existing = await storage[areaName].get(list);
          for (const name of list) {
            if (existing[name] !== undefined) await open(key, name, existing[name]);
            if (!values[name] || values[name].schemaVersion !== 1) fail("DATA");
            encrypted[name] = await seal(key, name, values[name]);
          }
          await storage[areaName].set(encrypted);
        });
      },
      remove(keys) {
        return run(async () => {
          await activeKey();
          await storage[areaName].remove(names(keys));
        });
      }
    });
  }
  return Object.freeze({
    minLength: MIN_LENGTH,
    state: () => run(state),
    setup: password => run(() => enter(password, true)),
    setupDevice: () => run(setupDevice),
    enablePassword: password => run(() => enablePassword(password)),
    disablePassword: password => run(() => withPassword(password, (_meta, key) => useDevice(key))),
    unlock: password => run(() => enter(password, false)),
    lock: () => run(async () => {
      if (automatic((await settings()).metadata)) fail("CHANGED");
      await lock();
    }),
    withdraw: () => run(async () => { await storage.local.remove(CONSENT); await lock(); }),
    changePassword: (current, next) => run(() => withPassword(current, (_metadata, key) => rekey(key, next, true))),
    issueRecovery: password => run(() => issueRecovery(password)),
    recoveryInfo: () => run(recoveryInfo),
    recover: (code, next) => run(() => recover(code, next)),
    resetLocked: (marker, confirmation) => run(() => resetLocked(marker, confirmation)),
    erase: () => run(erase),
    area: restrictedArea("local", RECORDS),
    sessionArea: restrictedArea("session", [HANDOFF])
  });
});
