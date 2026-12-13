/* Reusable Gemini text reference files. Local storage contains identifiers, never keys or source text. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterContextFiles = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const STORAGE_KEY = "zetaCharacter.contextFiles.v1";
  const ORIGIN = "https://generativelanguage.googleapis.com";
  const UPLOAD_ENDPOINT = `${ORIGIN}/upload/v1beta/files`;
  // Five 50k books and 40k of profile text, including JSON escape expansion.
  const MAX_TEXT_CHARS = 2000000, MAX_HTTP_BYTES = 65536, MAX_ENTRIES = 20, EXPIRY_MARGIN_MS = 60000;
  const NAME = /^files\/[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
  const MESSAGES = Object.freeze({
    INVALID_CONTEXT: "AI에 등록할 참고 설정을 확인해 주세요. 내용을 자동으로 자르지 않았습니다.",
    STORAGE: "AI 참고 자료의 등록 정보를 저장하거나 읽지 못했습니다. 일반 추천 요청문 복사 방식도 사용할 수 있습니다.",
    AUTH: "Google API 키 또는 참고 자료 사용 권한을 확인해 주세요.",
    RATE_LIMIT: "Gemini 파일 요청 한도에 도달했습니다. 자동 재시도하지 않습니다. 추천 요청문 복사 방식을 사용할 수 있습니다.",
    NETWORK: "AI 참고 자료 서버에 연결하지 못했습니다. 추천 요청문 복사 방식을 사용할 수 있습니다.",
    CANCELLED: "AI 참고 자료 요청을 취소했습니다. 작성한 내용은 유지합니다.",
    TIMEOUT: "AI 참고 자료 요청 시간이 초과되었습니다. 자동 재시도하지 않습니다.",
    INVALID_FILE: "AI 참고 자료의 주소·내용·유효 기간을 확인할 수 없습니다. 이 자료로 추천을 진행하지 않았습니다.",
    PROCESSING: "AI 참고 자료가 아직 처리 중입니다. 잠시 뒤 추천 버튼을 다시 눌러 주세요.",
    HTTP: "AI 참고 자료 등록 또는 확인에 실패했습니다. 추천 요청문 복사 방식을 사용할 수 있습니다."
  });
  class CharacterContextFilesError extends Error {
    constructor(code) { const safe = Object.hasOwn(MESSAGES, code) ? code : "HTTP";
      super(MESSAGES[safe]); this.name = "CharacterContextFilesError"; this.code = safe; }
  }
  const fail = code => { throw new CharacterContextFilesError(code); };
  const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
  function safeError(error) {
    const code = error instanceof CharacterContextFilesError ? error.code : "NETWORK";
    return { code, message: MESSAGES[code] };
  }
  function checkAbort(signal) { if (signal?.aborted) fail("CANCELLED"); }
  async function abortable(promise, signal) {
    checkAbort(signal);
    if (!signal) return promise;
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    const cancel = () => rejectAbort(new CharacterContextFilesError("CANCELLED"));
    signal.addEventListener("abort", cancel, { once: true });
    try { return await Promise.race([promise, aborted]); }
    finally { signal.removeEventListener("abort", cancel); }
  }
  function validateUri(value, name) {
    if (!NAME.test(name) || typeof value !== "string") fail("INVALID_FILE");
    let url; try { url = new URL(value); } catch { fail("INVALID_FILE"); }
    if (url.origin !== ORIGIN || url.username || url.password || url.search || url.hash
      || ![`/v1beta/${name}`, `/v1/${name}`].includes(url.pathname)) fail("INVALID_FILE");
    return url.href;
  }
  function validateUploadUrl(value) {
    let url; try { url = new URL(value); } catch { fail("INVALID_FILE"); }
    if (url.origin !== ORIGIN || url.username || url.password || url.hash
      || url.pathname !== "/upload/v1beta/files" || !url.searchParams.get("upload_id")) fail("INVALID_FILE");
    return url.href;
  }
  function normalizeRecord(value, time) {
    if (!plain(value) || typeof value.name !== "string" || value.mimeType !== "text/plain"
      || !Number.isFinite(value.expiresAt) || value.expiresAt <= time + EXPIRY_MARGIN_MS
      || !Number.isFinite(value.updatedAt) || value.updatedAt > time + EXPIRY_MARGIN_MS) return null;
    try { return { name: value.name, fileUri: validateUri(value.fileUri, value.name), mimeType: "text/plain",
      expiresAt: value.expiresAt, updatedAt: value.updatedAt }; } catch { return null; }
  }
  async function readPayload(response, signal) {
    const declared = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > MAX_HTTP_BYTES) fail("INVALID_FILE");
    let text = "";
    if (response.body?.getReader) {
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let bytes = 0;
      try {
        for (;;) {
          const chunk = await abortable(reader.read(), signal);
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > MAX_HTTP_BYTES) { void reader.cancel().catch(() => {}); fail("INVALID_FILE"); }
          text += decoder.decode(chunk.value, { stream: true });
        }
        text += decoder.decode();
      } finally { reader.releaseLock(); }
    } else {
      text = await abortable(response.text(), signal);
      if (new TextEncoder().encode(text).byteLength > MAX_HTTP_BYTES) fail("INVALID_FILE");
    }
    try { return JSON.parse(text); } catch { fail("INVALID_FILE"); }
  }
  function createStore({ storage = globalThis.chrome?.storage?.local, fetchImpl = globalThis.fetch,
    now = Date.now, cryptoImpl = globalThis.crypto, timeoutMs = 30000, pollIntervalMs = 500, maxPolls = 5 } = {}) {
    if (!storage?.get || !storage?.set || typeof fetchImpl !== "function" || !cryptoImpl?.subtle?.digest
      || typeof now !== "function" || !Number.isFinite(timeoutMs) || timeoutMs <= 0
      || !Number.isFinite(pollIntervalMs) || pollIntervalMs < 0 || !Number.isInteger(maxPolls) || maxPolls < 0 || maxPolls > 10) fail("STORAGE");
    let storageQueue = Promise.resolve();
    const pending = new Map();
    async function identify(input) {
      if (typeof input?.text !== "string" || !input.text.trim() || input.text.length > MAX_TEXT_CHARS) fail("INVALID_CONTEXT");
      if (typeof input.apiKey !== "string" || input.apiKey.length < 16 || input.apiKey.length > 4096
        || /[^\x21-\x7e]/.test(input.apiKey)) fail("AUTH");
      const bytes = new TextEncoder().encode(input.text);
      const digest = async data => new Uint8Array(await cryptoImpl.subtle.digest("SHA-256", data));
      const hash = await digest(bytes), hex = data => Array.from(data, b => b.toString(16).padStart(2, "0")).join("");
      const contentHash = hex(hash);
      const id = hex(await digest(new TextEncoder().encode(`${STORAGE_KEY}\n${input.apiKey}\n${contentHash}`)));
      const hashBase64 = btoa(String.fromCharCode(...hash));
      // Gemini has also returned base64(UTF-8 hex SHA256), as documented by its SDK maintainers.
      return { id, bytes, contentHash, hashBase64, hashHexBase64: btoa(contentHash), apiKey: input.apiKey };
    }
    async function entries() {
      let raw;
      try { raw = (await storage.get(STORAGE_KEY))?.[STORAGE_KEY]; } catch { fail("STORAGE"); }
      const result = {};
      if (raw?.schemaVersion === 1 && plain(raw.entries)) {
        for (const [id, value] of Object.entries(raw.entries)) {
          const record = normalizeRecord(value, now());
          if (/^[a-f0-9]{64}$/.test(id) && record) result[id] = record;
        }
      }
      return result;
    }
    function mutate(id, value) {
      const work = storageQueue.catch(() => {}).then(async () => {
        const all = await entries();
        if (value) all[id] = value; else delete all[id];
        const sorted = Object.entries(all).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_ENTRIES);
        try { await storage.set({ [STORAGE_KEY]: { schemaVersion: 1, entries: Object.fromEntries(sorted) } }); }
        catch { fail("STORAGE"); }
      });
      storageQueue = work; return work;
    }
    async function send(url, options, value, signal, { allowMissing = false, empty = false } = {}) {
      checkAbort(signal);
      let http;
      try { http = await abortable(Promise.resolve().then(() => fetchImpl(url, { ...options,
        credentials: "omit", redirect: "error", cache: "no-store", signal,
        headers: { ...options.headers, "x-goog-api-key": value.apiKey } })), signal); }
      catch (error) { if (error instanceof CharacterContextFilesError) throw error; fail(signal.aborted ? "CANCELLED" : "NETWORK"); }
      checkAbort(signal);
      if (http.status === 401 || http.status === 403) fail("AUTH");
      if (http.status === 429) fail("RATE_LIMIT");
      if (allowMissing && http.status === 404) return null;
      if (!http.ok) {
        let payload;
        try { payload = await readPayload(http, signal); } catch { checkAbort(signal); fail("HTTP"); }
        if (payload?.error?.code === 429 || payload?.error?.status === "RESOURCE_EXHAUSTED") fail("RATE_LIMIT");
        fail("HTTP");
      }
      if (empty) return http;
      let payload;
      try { payload = await readPayload(http, signal); }
      catch (error) { if (error instanceof CharacterContextFilesError) throw error; fail(signal.aborted ? "CANCELLED" : "INVALID_FILE"); }
      if (payload?.error?.code === 429 || payload?.error?.status === "RESOURCE_EXHAUSTED") fail("RATE_LIMIT");
      if (payload?.error) fail("HTTP");
      return payload;
    }
    function normalizeFile(file, value) {
      if (!plain(file) || file.mimeType !== "text/plain" || !["ACTIVE", "PROCESSING"].includes(file.state)) fail("INVALID_FILE");
      const expiresAt = Date.parse(file.expirationTime);
      if (!Number.isFinite(expiresAt) || expiresAt <= now() + EXPIRY_MARGIN_MS) fail("INVALID_FILE");
      if (file.state === "ACTIVE" && ![value.hashBase64, value.hashHexBase64].includes(file.sha256Hash)) fail("INVALID_FILE");
      if (file.sizeBytes !== undefined && Number(file.sizeBytes) !== value.bytes.byteLength) fail("INVALID_FILE");
      return { name: file.name, fileUri: validateUri(file.uri, file.name), mimeType: "text/plain", expiresAt, updatedAt: now() };
    }
    async function settle(file, value, signal, reused) {
      let record = normalizeFile(file, value);
      // Keep processing identifiers so a later explicit click can check them instead of uploading twice.
      await mutate(value.id, record);
      for (let attempt = 0; file.state === "PROCESSING"; attempt++) {
        if (attempt >= maxPolls) fail("PROCESSING");
        let timer;
        try { await abortable(new Promise(resolve => { timer = setTimeout(resolve, pollIntervalMs); }), signal); }
        finally { clearTimeout(timer); }
        const next = await send(`${ORIGIN}/v1beta/${record.name}`, { method: "GET" }, value, signal);
        if (next?.name !== record.name) fail("INVALID_FILE");
        file = next; record = normalizeFile(file, value);
      }
      checkAbort(signal);
      await mutate(value.id, record);
      return { name: record.name, fileUri: record.fileUri, mimeType: record.mimeType, expiresAt: record.expiresAt, reused };
    }
    async function ensureImpl(value, signal) {
      const saved = (await entries())[value.id];
      checkAbort(signal);
      if (saved) {
        const file = await send(`${ORIGIN}/v1beta/${saved.name}`, { method: "GET" }, value, signal, { allowMissing: true });
        if (file) {
          if (file.name !== saved.name) fail("INVALID_FILE");
          const expiration = Date.parse(file.expirationTime);
          if (Number.isFinite(expiration) && expiration > now() + EXPIRY_MARGIN_MS) return settle(file, value, signal, true);
        }
        await mutate(value.id, null);
      }
      checkAbort(signal);
      const start = await send(UPLOAD_ENDPOINT, { method: "POST", headers: {
        "Content-Type": "application/json", "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(value.bytes.byteLength), "X-Goog-Upload-Header-Content-Type": "text/plain"
      }, body: JSON.stringify({ file: { display_name: "Zeta character reference settings" } }) }, value, signal, { empty: true });
      const uploadUrl = validateUploadUrl(start.headers?.get?.("x-goog-upload-url"));
      const payload = await send(uploadUrl, { method: "POST", headers: {
        "Content-Type": "text/plain", "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"
      }, body: value.bytes }, value, signal);
      return settle(payload?.file, value, signal, false);
    }
    async function run(input, operation) {
      checkAbort(input?.signal);
      const controller = new AbortController();
      let timedOut = false;
      const cancel = () => controller.abort();
      input?.signal?.addEventListener("abort", cancel, { once: true });
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      try {
        const value = await abortable(identify(input), controller.signal);
        checkAbort(controller.signal);
        // Serialize requests for identical settings in this store; later callers verify the saved resource.
        const prior = pending.get(value.id) || Promise.resolve();
        const task = prior.catch(() => {}).then(() => { checkAbort(controller.signal); return operation(value, controller.signal); });
        pending.set(value.id, task);
        try { return await abortable(task, controller.signal); }
        finally { if (pending.get(value.id) === task) { void task.finally(() => {
          if (pending.get(value.id) === task) pending.delete(value.id);
        }).catch(() => {}); } }
      } catch (error) {
        if (controller.signal.aborted) fail(timedOut ? "TIMEOUT" : "CANCELLED");
        if (error instanceof CharacterContextFilesError) throw error;
        fail("NETWORK");
      } finally { clearTimeout(timer); input?.signal?.removeEventListener("abort", cancel); }
    }
    const ensure = input => run(input, ensureImpl);
    const remove = input => run(input, async (value, signal) => {
      const saved = (await entries())[value.id];
      checkAbort(signal);
      if (!saved) return { deleted: false };
      await send(`${ORIGIN}/v1beta/${saved.name}`, { method: "DELETE" }, value, signal, { allowMissing: true, empty: true });
      await mutate(value.id, null);
      return { deleted: true };
    });
    return Object.freeze({ ensure, remove });
  }
  return Object.freeze({ STORAGE_KEY, UPLOAD_ENDPOINT, MAX_TEXT_CHARS, MAX_HTTP_BYTES, MAX_ENTRIES,
    createStore, safeError, CharacterContextFilesError });
});
