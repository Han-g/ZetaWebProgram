"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto, createHash } = require("node:crypto");
const Files = require("../extension/src/character-context-files.js");
const Design = require("../extension/src/character-design-core.js");
const ORIGIN = "https://generativelanguage.googleapis.com";
const key = "test-google-key-not-a-real-key", text = "기본 설정\n한글과 🐈, 줄바꿈을 그대로 보존\n";
function fixture(options = {}) {
  let time = Date.parse("2026-12-08T00:00:00Z"), sequence = 0;
  const data = { unrelated: { keep: true } }, calls = [], remote = new Map();
  const storage = { get: async name => ({ [name]: structuredClone(data[name]) }),
    set: async value => Object.assign(data, structuredClone(value)) };
  const state = { status: null, missing: false, processing: 0, corrupt: null, uploadUrl: null };
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    if (state.status) return new Response(JSON.stringify({ error: { message: key } }), { status: state.status });
    if (url === Files.UPLOAD_ENDPOINT) return new Response("", { headers: { "x-goog-upload-url":
      state.uploadUrl || `${Files.UPLOAD_ENDPOINT}?upload_id=upload-${++sequence}&upload_protocol=resumable` } });
    if (url.startsWith(Files.UPLOAD_ENDPOINT + "?")) {
      const name = `files/file-${sequence}`;
      const file = { name, uri: `${ORIGIN}/v1beta/${name}`, mimeType: "text/plain",
        state: state.processing > 0 ? "PROCESSING" : "ACTIVE",
        sha256Hash: Buffer.from(createHash("sha256").update(init.body).digest("hex"), "utf8").toString("base64"),
        sizeBytes: String(init.body.byteLength), expirationTime: new Date(time + 48 * 60 * 60 * 1000).toISOString() };
      state.corrupt?.(file); remote.set(name, file);
      return Response.json({ file });
    }
    const name = new URL(url).pathname.replace(/^\/v1beta\//, "");
    if (init.method === "DELETE") { remote.delete(name); return new Response(null, { status: 204 }); }
    if (state.missing || !remote.has(name)) { state.missing = false; return new Response("", { status: 404 }); }
    const file = structuredClone(remote.get(name));
    if (state.processing > 0) { state.processing--; file.state = state.processing > 0 ? "PROCESSING" : "ACTIVE"; remote.set(name, file); }
    return Response.json(file);
  };
  const create = extra => Files.createStore({ storage, fetchImpl, now: () => time, cryptoImpl: webcrypto,
    pollIntervalMs: 1, ...options, ...extra });
  return { data, calls, remote, storage, state, create, store: create(), advance: ms => { time += ms; } };
}
test("settings upload once and reopen reuses a verified file with no raw settings or key persisted", async () => {
  const f = fixture(), first = await f.store.ensure({ text, apiKey: key });
  assert.equal(first.reused, false); assert.equal(first.mimeType, "text/plain");
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].headers["X-Goog-Upload-Header-Content-Length"], String(Buffer.byteLength(text)));
  assert.equal(new TextDecoder().decode(f.calls[1].body), text);
  for (const call of f.calls) {
    assert.equal(call.credentials, "omit"); assert.equal(call.redirect, "error");
    assert.equal(call.headers["x-goog-api-key"], key); assert.equal(call.url.includes(key), false);
  }
  const serialized = JSON.stringify(f.data);
  assert.equal(serialized.includes(key), false); assert.equal(serialized.includes("한글"), false);
  assert.deepEqual(f.data.unrelated, { keep: true });
  const reopened = f.create(), second = await reopened.ensure({ text, apiKey: key });
  assert.equal(second.reused, true); assert.equal(second.fileUri, first.fileUri);
  assert.equal(f.calls.length, 3); assert.equal(f.calls[2].method, "GET");
  assert.equal(JSON.stringify(second).includes(key), false);
});

test("all recommended profiles reach the reusable API file and editing any alternative refreshes it", async () => {
  const f = fixture(), input = { episode: "기숙사에서 첫 인사를 나눈다.",
    recommendedProfile: "[추천 대화 프로필 1]\n전학생\n[추천 대화 프로필 2]\n지도 교사" };
  const request = Design.buildRequest(input), first = await f.store.ensure({ text: request.contextText, apiKey: key });
  const uploaded = new TextDecoder().decode(f.calls.find(call => call.body instanceof Uint8Array).body);
  assert.equal(JSON.parse(uploaded).references.find(item => item.id === "recommended-player-profiles").text, input.recommendedProfile);
  const reused = await f.create().ensure({ text: Design.buildRequest(input).contextText, apiKey: key });
  assert.equal(reused.fileUri, first.fileUri); assert.equal(reused.reused, true);
  const changed = Design.buildRequest({ ...input, recommendedProfile: input.recommendedProfile.replace("지도 교사", "도서관 사서") });
  const next = await f.store.ensure({ text: changed.contextText, apiKey: key });
  assert.notEqual(next.fileUri, first.fileUri); assert.equal(next.reused, false);
  assert.ok(!JSON.stringify(f.data).includes("전학생"), "the reusable-file cache retains metadata only");
});
test("both raw digest base64 and Gemini hexadecimal digest base64 verify the exact uploaded content", async () => {
  const f = fixture();
  f.state.corrupt = file => { file.sha256Hash = createHash("sha256").update(text).digest("base64"); };
  assert.equal((await f.store.ensure({ text, apiKey: key })).reused, false);
  assert.equal((await f.create().ensure({ text, apiKey: key })).reused, true);
});
test("settings and key changes use separate remote references, while switching back reuses the original", async () => {
  const f = fixture(), first = await f.store.ensure({ text, apiKey: key });
  const changed = await f.store.ensure({ text: text + "변경", apiKey: key });
  const anotherKey = await f.store.ensure({ text, apiKey: key + "-second" });
  assert.notEqual(changed.name, first.name); assert.notEqual(anotherKey.name, first.name);
  assert.equal((await f.store.ensure({ text, apiKey: key })).name, first.name);
  assert.equal(f.calls.filter(call => call.url === Files.UPLOAD_ENDPOINT).length, 3);
});

test("changing only the selected episode creates a new reference file while exact episode reuse keeps its file", async () => {
  const f = fixture();
  const context = episode => JSON.stringify({ schemaVersion: 1, kind: "zeta-character-context", references: [
    { id: "episode", label: "선택한 에피소드", text: episode }
  ] });
  const firstText = context("야간 도서관에서 문서를 발견한다."), secondText = context("항구에서 실종된 동료를 찾는다.");
  const first = await f.store.ensure({ text: firstText, apiKey: key });
  const second = await f.store.ensure({ text: secondText, apiKey: key });
  assert.notEqual(first.fileUri, second.fileUri);
  const restored = await f.create().ensure({ text: firstText, apiKey: key });
  assert.equal(restored.fileUri, first.fileUri);
  assert.equal(restored.reused, true);
  assert.equal(f.calls.filter(call => call.url === Files.UPLOAD_ENDPOINT).length, 2);
  assert.equal(JSON.stringify(f.data).includes("도서관"), false);
});
test("expired metadata and server-deleted files upload a fresh copy on explicit request", async () => {
  for (const reason of ["local-expiry", "remote-expiry", "deleted"]) {
    const f = fixture(), first = await f.store.ensure({ text, apiKey: key });
    if (reason === "local-expiry") f.advance(49 * 60 * 60 * 1000);
    if (reason === "remote-expiry") f.remote.get(first.name).expirationTime = "2026-12-07T00:00:00Z";
    if (reason === "deleted") f.state.missing = true;
    const next = await f.create().ensure({ text, apiKey: key });
    assert.equal(next.reused, false); assert.notEqual(next.name, first.name);
  }
});
test("processing is bounded and never returned as usable; later explicit request checks the saved file", async () => {
  const f = fixture({ maxPolls: 2 }); f.state.processing = 4;
  await assert.rejects(f.store.ensure({ text, apiKey: key }), { code: "PROCESSING" });
  assert.equal(f.calls.length, 4);
  const result = await f.create().ensure({ text, apiKey: key });
  assert.equal(result.reused, true);
  assert.equal(f.calls.filter(call => call.url === Files.UPLOAD_ENDPOINT).length, 1);
});
test("the upload URL cannot move settings or the key to another origin, endpoint or credentials URL", async () => {
  for (const url of ["https://attacker.invalid/upload/v1beta/files?upload_id=x",
    `${ORIGIN}/v1beta/models/x?upload_id=x`, `${ORIGIN}/upload/v1beta/files`,
    "https://user:password@generativelanguage.googleapis.com/upload/v1beta/files?upload_id=x",
    `${Files.UPLOAD_ENDPOINT}?upload_id=x#bad`]) {
    const f = fixture(); f.state.uploadUrl = url;
    await assert.rejects(f.store.ensure({ text, apiKey: key }), { code: "INVALID_FILE" });
    assert.equal(f.calls.length, 1); assert.equal(f.data[Files.STORAGE_KEY], undefined);
  }
});
test("wrong content hashes, resource addresses, MIME types or statuses cannot become usable references", async () => {
  for (const corrupt of [file => { file.sha256Hash = "invalid"; }, file => { file.mimeType = "image/png"; },
    file => { file.uri = "https://attacker.invalid/file"; }, file => { file.uri += "?key=bad"; },
    file => { file.uri = `${ORIGIN}/v1beta/files/another`; }, file => { file.name = "files/../../models"; },
    file => { file.state = "FAILED"; }, file => { delete file.expirationTime; },
    file => { file.sizeBytes = "1"; }]) {
    const f = fixture(); f.state.corrupt = corrupt;
    await assert.rejects(f.store.ensure({ text, apiKey: key }), { code: "INVALID_FILE" });
    assert.equal(f.data[Files.STORAGE_KEY], undefined);
  }
});
test("reused files are checked for the expected content and identity", async () => {
  for (const mutate of [file => { file.sha256Hash = "wrong"; }, file => { file.name = "files/another"; }]) {
    const f = fixture(), first = await f.store.ensure({ text, apiKey: key });
    mutate(f.remote.get(first.name));
    await assert.rejects(f.create().ensure({ text, apiKey: key }), { code: "INVALID_FILE" });
    assert.equal(f.calls.length, 3);
  }
});
test("auth, quota and HTTP failures make no automatic retry and never expose response text", async () => {
  for (const [status, code] of [[401, "AUTH"], [403, "AUTH"], [429, "RATE_LIMIT"], [500, "HTTP"]]) {
    const f = fixture(); f.state.status = status;
    await assert.rejects(f.store.ensure({ text, apiKey: key }), error => {
      assert.equal(Files.safeError(error).code, code); assert.equal(JSON.stringify(Files.safeError(error)).includes(key), false); return true;
    });
    assert.equal(f.calls.length, 1);
  }
});
test("abort and timeout settle even if fetch ignores the abort signal", async () => {
  for (const kind of ["abort", "timeout"]) {
    const f = fixture(), controller = new AbortController(); let calls = 0, wireSignal;
    const store = f.create({ timeoutMs: 1000, fetchImpl: (_url, init) => {
      calls++; wireSignal = init.signal;
      if (kind === "abort") queueMicrotask(() => controller.abort());
      return new Promise(() => {});
    } });
    await assert.rejects(store.ensure({ text, apiKey: key, signal: controller.signal }), { code: kind === "abort" ? "CANCELLED" : "TIMEOUT" });
    assert.equal(calls, 1); assert.equal(wireSignal.aborted, true);
  }
});
test("quota error payloads on HTTP 400 are reported without retry or provider payload exposure", async () => {
  const f = fixture(); let calls = 0;
  const store = f.create({ fetchImpl: async () => {
    calls++; return Response.json({ error: { status: "RESOURCE_EXHAUSTED", message: key } }, { status: 400 });
  } });
  await assert.rejects(store.ensure({ text, apiKey: key }), { code: "RATE_LIMIT" });
  assert.equal(calls, 1);
});
test("invalid data, keys and pre-cancelled operations do not upload", async () => {
  const f = fixture(), controller = new AbortController(); controller.abort();
  for (const input of [{ text: "", apiKey: key }, { text: "x".repeat(Files.MAX_TEXT_CHARS + 1), apiKey: key },
    { text, apiKey: "short" }, { text, apiKey: key, signal: controller.signal }]) {
    await assert.rejects(f.store.ensure(input));
  }
  assert.equal(f.calls.length, 0);
});
test("remove deletes only the matching remote file and leaves unrelated settings untouched", async () => {
  const f = fixture(), first = await f.store.ensure({ text, apiKey: key });
  const second = await f.store.ensure({ text: text + "別", apiKey: key });
  assert.deepEqual(await f.create().remove({ text, apiKey: key }), { deleted: true });
  assert.equal(f.remote.has(first.name), false); assert.equal(f.remote.has(second.name), true);
  assert.deepEqual(f.data.unrelated, { keep: true });
  assert.deepEqual(await f.store.remove({ text, apiKey: key }), { deleted: false });
});
test("simultaneous same-context clicks in one store do not duplicate uploads", async () => {
  const f = fixture();
  const values = await Promise.all([f.store.ensure({ text, apiKey: key }), f.store.ensure({ text, apiKey: key })]);
  assert.equal(values[0].name, values[1].name);
  assert.equal(f.calls.filter(call => call.url === Files.UPLOAD_ENDPOINT).length, 1);
});
test("stored metadata is bounded and storage failures do not silently downgrade reuse", async () => {
  const f = fixture();
  for (let i = 0; i < Files.MAX_ENTRIES + 2; i++) {
    f.advance(1); await f.store.ensure({ text: text + i, apiKey: key });
  }
  assert.equal(Object.keys(f.data[Files.STORAGE_KEY].entries).length, Files.MAX_ENTRIES);
  const broken = f.create({ storage: { get: async () => { throw new Error(key); }, set: async () => {} } });
  const count = f.calls.length;
  await assert.rejects(broken.ensure({ text, apiKey: key }), { code: "STORAGE" });
  assert.equal(f.calls.length, count);
});
test("oversized provider payloads fail without storing a usable file", async () => {
  for (const result of [() => new Response("x".repeat(Files.MAX_HTTP_BYTES + 1)),
    () => new Response("{}", { headers: { "content-length": String(Files.MAX_HTTP_BYTES + 1) } })]) {
    const f = fixture(); let calls = 0;
    const store = f.create({ fetchImpl: async () => ++calls === 1
      ? new Response("", { headers: { "x-goog-upload-url": `${Files.UPLOAD_ENDPOINT}?upload_id=x` } }) : result() });
    await assert.rejects(store.ensure({ text, apiKey: key }), { code: "INVALID_FILE" });
    assert.equal(f.data[Files.STORAGE_KEY], undefined);
  }
});
