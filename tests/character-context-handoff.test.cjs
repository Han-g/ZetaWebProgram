"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto, createHash } = require("node:crypto");
const Files = require("../extension/src/character-context-files.js");
const Api = require("../extension/src/character-design-api.js");
const Service = require("../extension/src/character-design-service.js");
const Settings = require("../extension/src/image-settings-core.js");

test("close/reopen reuses episode context while traits and creativity remain per-request; changed, expired and deleted files refresh", async () => {
  let now = Date.parse("2026-12-08T00:00:00Z"), uploads = 0;
  const fixed = { pinned: true, text: "기존 고정 기억" };
  const local = { legacyMemory: fixed }, remote = new Map(), wires = [];
  const storage = { async get(key) { return { [key]: structuredClone(local[key]) }; },
    async set(value) { Object.assign(local, structuredClone(value)); } };
  let apiKey = "test-google-reference-key-one";
  const chromeApi = { permissions: { async contains() { return true; } }, storage: { local: storage,
    session: { async get(key) { assert.equal(key, Settings.keyStorageKey("google")); return { [key]: apiKey }; } } } };
  const fetchImpl = async (url, options) => {
    wires.push({ url, options });
    if (url.endsWith("/upload/v1beta/files")) return new Response("", { headers: {
      "x-goog-upload-url": "https://generativelanguage.googleapis.com/upload/v1beta/files?upload_id=unit-test"
    } });
    if (url.includes("upload_id=")) {
      uploads++;
      const content = Buffer.from(options.body), name = `files/context-${uploads}`;
      const file = { name, uri: `https://generativelanguage.googleapis.com/v1beta/${name}`, state: "ACTIVE", mimeType: "text/plain",
        sha256Hash: Buffer.from(createHash("sha256").update(content).digest("hex")).toString("base64"),
        sizeBytes: String(content.byteLength), expirationTime: new Date(now + 48 * 3600000).toISOString() };
      remote.set(name, { file, content: content.toString("utf8"), key: options.headers["x-goog-api-key"] });
      return Response.json({ file });
    }
    if (options.method === "GET") {
      const entry = remote.get(new URL(url).pathname.replace("/v1beta/", ""));
      if (!entry) return new Response("{}", { status: 404 });
      assert.equal(entry.key, options.headers["x-goog-api-key"]);
      return Response.json(entry.file);
    }
    assert.equal(url, Api.ENDPOINT);
    const body = JSON.parse(options.body), parts = body.contents[0].parts;
    const entry = remote.get(new URL(parts[0].fileData.fileUri).pathname.replace("/v1beta/", ""));
    const context = JSON.parse(entry.content), concept = context.references.find(ref => ref.id === "concept").text;
    const episode = context.references.find(ref => ref.id === "episode").text;
    assert.equal(options.body.includes(concept), false);
    assert.equal(options.body.includes(episode), false);
    assert.equal(Object.hasOwn(context, "creativity"), false);
    const count = body.generationConfig.responseJsonSchema.properties.candidates.minItems;
    const requestId = body.generationConfig.responseJsonSchema.properties.requestId.enum[0];
    const result = { schemaVersion: 1, requestId, worldSummary: concept, castSummary: "경비대장", unknowns: [],
      candidates: Array.from({ length: count }, (_, i) => ({ id: `kind-${i}`, title: "기록관", target: "신중한 기록관",
        appearance: "짧은 머리", personality: "신중함", ability: "문서 감별에는 시간이 필요함", scene: "기록실", constraints: "마법 제외",
        rationale: "에피소드의 분실 장부를 조사하는 인물로 참여함", sourceIds: ["episode"], uncertainties: ["새 인물"] })) };
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(result) }] } }] });
  };
  const openPage = () => Service.createService({ chromeApi,
    client: Api.createClient({ fetchImpl }),
    contextStore: Files.createStore({ storage, fetchImpl, cryptoImpl: webcrypto, now: () => now }) });
  const input = { fields: { episode: "새벽 부두에서 분실 장부를 찾는 경비대장을 만난다.", concept: "오직 증기로 움직이는 새벽 항구", character: "도시 경비대장", target: "첫 번째 인물" }, creativity: "faithful", reuseContext: true };
  const first = await openPage().recommend(input);
  assert.equal(first.context.reused, false); assert.equal(uploads, 1);
  input.fields.target = "두 번째 인물";
  input.creativity = "expansive";
  const reopened = await openPage().recommend(input);
  assert.equal(reopened.context.reused, true); assert.equal(uploads, 1);
  assert.equal(reopened.response.worldSummary, input.fields.concept);
  assert.match(wires.at(-1).options.body, /두 번째 인물/);
  assert.doesNotMatch(wires.at(-1).options.body, /첫 번째 인물/);
  assert.match(wires.at(-1).options.body, /expansive/);
  assert.notEqual(first.requestId, reopened.requestId);
  input.fields.episode = "저녁 창고에서 분실 장부의 단서를 발견하고 경비대장에게 전달한다.";
  assert.equal((await openPage().recommend(input)).context.reused, false); assert.equal(uploads, 2);
  assert.ok([...remote.values()].at(-1).content.includes(input.fields.episode));
  input.fields.concept = "오직 바람으로 움직이는 저녁 항구";
  assert.equal((await openPage().recommend(input)).context.reused, false); assert.equal(uploads, 3);
  now += 49 * 3600000;
  assert.equal((await openPage().recommend(input)).context.reused, false); assert.equal(uploads, 4);
  remote.clear();
  assert.equal((await openPage().recommend(input)).context.reused, false); assert.equal(uploads, 5);
  apiKey = "test-google-reference-key-two";
  assert.equal((await openPage().recommend(input)).context.reused, false); assert.equal(uploads, 6);
  assert.deepEqual(local.legacyMemory, fixed);
  assert.equal(JSON.stringify(local).includes("test-google-reference-key"), false);
  assert.equal(JSON.stringify(local).includes(input.fields.concept), false);
  assert.equal(JSON.stringify(local).includes(input.fields.episode), false);
  assert.ok(wires.every(wire => wire.options.credentials === "omit" && wire.options.redirect === "error"));
});
