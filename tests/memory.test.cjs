"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Memory = require("../extension/src/memory-core.js");
const roomKey = "https://zeta-ai.io:room-a";
const source = { roomKey, messageId: "message-answer-1", version: 2, hash: "a1b2c3d4",
  variantKey: "slide:1", observationId: "observation-a" };
const options = (id = "memory-1", now = 100) => ({ now, idFactory: () => id });
const add = (patch = {}) => Memory.applyManual(Memory.emptyRoom(roomKey),
  { type: "add", text: "약속은 도서관이다.", category: "promise", source, ...patch }, options()).room;

test("room keys remain isolated and malformed or future schemas are never silently reset", () => {
  const rooms = [roomKey, "room/a", "room%2Fa", "방 🌸"];
  assert.equal(new Set(rooms.map(Memory.storageKey)).size, rooms.length);
  assert.equal(Memory.legacyStorageKey(roomKey), "zetaProbe.memory.v1." + encodeURIComponent(roomKey));
  assert.equal(Memory.previousStorageKey(roomKey), "zetaProbe.memory.v2." + encodeURIComponent(roomKey));
  assert.equal(Memory.storageKey(roomKey), "zetaProbe.memory.v3." + encodeURIComponent(roomKey));
  assert.notEqual(Memory.storageKey(roomKey), Memory.legacyStorageKey(roomKey));
  for (const value of [undefined, null, "old text", {},
    ...[2, 4].map(schemaVersion => ({ ...Memory.emptyRoom(roomKey), schemaVersion }))]) {
    assert.throws(() => Memory.normalizeRoom(value, roomKey));
  }
  assert.throws(() => Memory.normalizeRoom(Memory.emptyRoom("other-room"), roomKey));
  assert.throws(() => Memory.storageKey("\ud800"));
});

test("legacy text migrates once as a pinned item without inventing message provenance", () => {
  const migrated = Memory.migrateLegacy(" 약속\r\n\r\n시간은 세 시 🌸 ", roomKey, options());
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.items.length, 1);
  assert.deepEqual(migrated.items[0], { id: "memory-1", text: "약속\n\n시간은 세 시 🌸", pinned: true,
    source: null, revision: 1, createdAt: 100, updatedAt: 100, origin: "legacy",
    category: "uncategorized", reviewStatus: "accepted" });
  assert.equal(Memory.memoryText(migrated), "약속\n\n시간은 세 시 🌸");
  assert.deepEqual(Memory.migrateLegacy(" \n ", roomKey, options()), Memory.emptyRoom(roomKey));
  assert.throws(() => Memory.migrateLegacy({ text: "invalid" }, roomKey, options()));
});

test("manual add records source identity and deep copies caller data", () => {
  const empty = Memory.emptyRoom(roomKey), input = { type: "add", text: " 장소: 도서관 ",
    category: "situation", source: { ...source } };
  const result = Memory.applyManual(empty, input, options());
  assert.equal(result.reason, "created");
  assert.equal(result.room.revision, 1);
  assert.equal(result.room.items[0].pinned, true);
  assert.equal(result.room.items[0].category, "situation");
  assert.equal(result.room.items[0].reviewStatus, "accepted");
  assert.deepEqual(result.room.items[0].source, source);
  assert.deepEqual(empty.items, []);
  input.source.messageId = "changed";
  assert.equal(result.room.items[0].source.messageId, source.messageId);
  const manual = add({ source: null, pinned: false });
  assert.equal(manual.items[0].source, null);
  assert.equal(manual.items[0].pinned, false);
});

test("source rejects missing IDs, versions, fingerprints, sessions and cross-room references", () => {
  const invalid = [{ messageId: "" }, { version: 0 }, { version: 1.5 }, { hash: "invalid" },
    { observationId: "" }, { roomKey: "room-b" }, { variantKey: "" }];
  for (const patch of invalid) assert.throws(() => add({ source: { ...source, ...patch } }));
  assert.throws(() => Memory.applyAutomatic(Memory.emptyRoom(roomKey), { text: "자동 기억", source: null }, options()));
  assert.throws(() => Memory.applyAutomatic(Memory.emptyRoom(roomKey), { text: "자동 기억" }, options()));
});

test("automatic updates cannot alter any field of a pinned memory even through payload flags", () => {
  const room = add(), snapshot = structuredClone(room);
  const result = Memory.applyAutomatic(room, { id: "memory-1", expectedRevision: 1, text: "장소는 카페이다.",
    pinned: false, actor: "manual", origin: "manual", source: { ...source, version: 3 }, revision: 999,
    createdAt: 0, updatedAt: 999, category: "invalid", reviewStatus: "rejected" }, options("unused", 500));
  assert.equal(result.changed, false);
  assert.equal(result.reason, "pinned");
  assert.deepEqual(result.room, snapshot);
  assert.deepEqual(room, snapshot);
  assert.notEqual(result.room.items[0], room.items[0]);
  assert.notEqual(result.room.items[0].source, room.items[0].source);
});

test("manual edits may change pinned text while preserving source unless explicitly replaced", () => {
  const room = add();
  const result = Memory.applyManual(room, { type: "edit", id: "memory-1", expectedRevision: 1,
    text: "사용자가 바꾼 장소: 공원" }, options("unused", 200));
  assert.equal(result.room.items[0].pinned, true);
  assert.equal(result.room.items[0].revision, 2);
  assert.equal(result.room.items[0].createdAt, 100);
  assert.equal(result.room.items[0].updatedAt, 200);
  assert.deepEqual(result.room.items[0].source, source);
  assert.equal(room.items[0].text, "약속은 도서관이다.");
  const cleared = Memory.applyManual(result.room, { type: "edit", id: "memory-1", expectedRevision: 2,
    text: "출처 없는 직접 기록", source: null }, options("unused", 300));
  assert.equal(cleared.room.items[0].source, null);
});

test("pinning after an automatic request began blocks its delayed result", () => {
  const original = add({ pinned: false });
  const pinned = Memory.applyManual(original, { type: "pin", id: "memory-1", expectedRevision: 1,
    pinned: true }, options("unused", 200)).room;
  const late = Memory.applyAutomatic(pinned, { id: "memory-1", expectedRevision: 1,
    text: "늦게 도착한 자동 결과", source }, options("unused", 300));
  assert.equal(late.reason, "pinned");
  assert.deepEqual(late.room, pinned);
  assert.throws(() => Memory.applyManual(pinned, { type: "edit", id: "memory-1", expectedRevision: 1,
    text: "오래된 편집 내용", pinned: false }, options()));
  assert.throws(() => Memory.applyManual(pinned, { type: "delete", id: "memory-1", expectedRevision: 1 }, options()));
});

test("automatic updates require the current item revision and refresh provenance atomically", () => {
  const room = add({ pinned: false, reviewStatus: "pending" });
  const patch = { id: "memory-1", expectedRevision: 1, text: "약속은 공원이다.",
    source: { ...source, version: 3, hash: "01234567", observationId: "observation-b" }, pinned: true };
  const result = Memory.applyAutomatic(room, patch, options("unused", 200));
  assert.equal(result.changed, true);
  assert.equal(result.room.items[0].pinned, false);
  assert.equal(result.room.items[0].reviewStatus, "pending");
  assert.equal(result.room.items[0].revision, 2);
  assert.deepEqual(result.room.items[0].source, patch.source);
  assert.equal(Memory.applyAutomatic(result.room, patch, options()).reason, "stale");
  assert.equal(Memory.applyAutomatic(result.room, { ...patch, expectedRevision: undefined }, options()).reason, "stale");
});

test("deleted IDs are not resurrected and automatic duplicates never replace pinned provenance", () => {
  const room = add();
  const duplicate = Memory.applyAutomatic(room, { text: room.items[0].text,
    source: { ...source, version: 10 }, category: "promise" }, options("new", 200));
  assert.equal(duplicate.reason, "duplicate");
  assert.deepEqual(duplicate.room, room);
  const removed = Memory.applyManual(room, { type: "delete", id: "memory-1", expectedRevision: 1 }, options()).room;
  const late = Memory.applyAutomatic(removed, { id: "memory-1", expectedRevision: 1,
    text: "되살릴 내용", source }, options());
  assert.equal(late.reason, "missing");
  assert.deepEqual(late.room.items, []);
});

test("automatic additions are always pending and unpinning never withdraws user approval", () => {
  const auto = Memory.applyAutomatic(Memory.emptyRoom(roomKey), { text: "자동 추출 후보", source,
    category: "event", pinned: true, actor: "manual", reviewStatus: "accepted", origin: "manual" }, options()).room;
  assert.equal(auto.items[0].pinned, false);
  assert.equal(auto.items[0].origin, "automatic");
  assert.equal(auto.items[0].reviewStatus, "pending");
  assert.equal(Memory.memoryText(auto), "");
  const pinned = add();
  const unpinned = Memory.applyManual(pinned, { type: "pin", id: "memory-1", expectedRevision: 1,
    pinned: false }, options("unused", 200)).room;
  const blocked = Memory.applyAutomatic(unpinned, { id: "memory-1", expectedRevision: 2,
    text: "승인을 우회하는 자동 갱신", source }, options("unused", 300));
  assert.equal(blocked.reason, "review_required");
  assert.deepEqual(blocked.room, unpinned);
  const pending = Memory.applyManual(unpinned, { type: "review", id: "memory-1", expectedRevision: 2,
    reviewStatus: "pending" }, options("unused", 300)).room;
  assert.equal(Memory.applyAutomatic(pending, { id: "memory-1", expectedRevision: 3,
    text: "검토 대기로 전환 후 허용된 자동 갱신", source }, options("unused", 400)).changed, true);
});

test("no-op updates do not advance timestamps or revisions and aggregate text stays within prompt limits", () => {
  const room = add({ pinned: false, reviewStatus: "pending" });
  assert.deepEqual(Memory.applyAutomatic(room, { id: "memory-1", expectedRevision: 1,
    text: room.items[0].text, source }, options("unused", 500)).room, room);
  assert.deepEqual(Memory.applyManual(room, { type: "pin", id: "memory-1", expectedRevision: 1,
    pinned: false }, options("unused", 500)).room, room);
  const full = add({ text: "🌸".repeat(Memory.TEXT_LIMIT), source: null });
  assert.equal([...Memory.memoryText(full)].length, Memory.TEXT_LIMIT);
  assert.throws(() => Memory.applyManual(full, { type: "add", text: "x", category: "event" }, options("second")), /12,000/);
  assert.throws(() => add({ text: "x".repeat(Memory.TEXT_LIMIT + 1) }), /12,000/);
  const duplicateId = structuredClone(room); duplicateId.items.push(structuredClone(room.items[0]));
  assert.throws(() => Memory.normalizeRoom(duplicateId), /중복/);
});

test("the item cap rejects overflow and corrupt pinned flags never become editable defaults", () => {
  let room = Memory.emptyRoom(roomKey);
  for (let n = 0; n < Memory.MAX_ITEMS; n++) {
    room = Memory.applyManual(room, { type: "add", text: `기억 ${n}`, category: "event" }, options(`m-${n}`, n)).room;
  }
  assert.throws(() => Memory.applyManual(room, { type: "add", text: "초과", category: "event" }, options("extra")), /100개/);
  const corrupt = add(); corrupt.items[0].pinned = "false";
  assert.throws(() => Memory.applyAutomatic(corrupt, { id: "memory-1", expectedRevision: 1,
    text: "변경", source }, options()));
});

test("stored pinned text and provenance are never silently normalized by an automatic update", () => {
  for (const change of [item => { item.text = "  기존 기억  "; }, item => { item.source.hash = "A1B2C3D4"; },
    item => { delete item.source.variantKey; }]) {
    const corrupt = add(); change(corrupt.items[0]);
    const before = structuredClone(corrupt);
    assert.throws(() => Memory.applyAutomatic(corrupt, { id: "memory-1", expectedRevision: 1,
      text: "자동 수정", source }, options()));
    assert.deepEqual(corrupt, before);
  }
});

test("v2 migration preserves every existing field and activates unclassified memories without mutation", () => {
  const previous = { schemaVersion: 2, roomKey, revision: 8, items: [
    { id: "pinned-old", text: "출생지는 서울이다.", pinned: true, source: { ...source }, revision: 4,
      createdAt: 10, updatedAt: 80, origin: "manual" },
    { id: "auto-old", text: "지금 학교에 있다.", pinned: false, source: null, revision: 2,
      createdAt: 20, updatedAt: 50, origin: "automatic" }
  ] };
  const before = structuredClone(previous);
  const migrated = Memory.migrateV2(previous, roomKey);
  assert.deepEqual(previous, before);
  assert.equal(migrated.schemaVersion, 3);
  assert.equal(migrated.revision, previous.revision);
  assert.equal(migrated.roomKey, previous.roomKey);
  for (const [index, item] of migrated.items.entries()) {
    const { category, reviewStatus, ...originalFields } = item;
    assert.equal(category, "uncategorized");
    assert.equal(reviewStatus, "accepted");
    assert.deepEqual(originalFields, previous.items[index]);
  }
  migrated.items[0].source.messageId = "edited-copy";
  assert.equal(previous.items[0].source.messageId, source.messageId);
  assert.equal(Memory.memoryText(migrated), previous.items.map(item => item.text).join("\n\n"));
  assert.deepEqual(Memory.migrateV2({ schemaVersion: 2, roomKey, revision: 0, items: [] }), Memory.emptyRoom(roomKey));
  for (const change of [value => { value.items[0].pinned = "true"; },
    value => { value.items[0].source.hash = "BAD"; }, value => { value.items[0].text = " noncanonical "; },
    value => { value.items[0].revision = 9; }, value => { value.schemaVersion = 3; },
    value => { value.roomKey = "different-room"; }]) {
    const invalid = structuredClone(previous); change(invalid);
    const snapshot = structuredClone(invalid);
    assert.throws(() => Memory.migrateV2(invalid, roomKey));
    assert.deepEqual(invalid, snapshot);
  }
});

test("new memories require one of five categories and stored v3 enum corruption is rejected", () => {
  const categories = ["character", "relationship", "event", "promise", "situation"];
  for (const category of categories) assert.equal(add({ category }).items[0].category, category);
  for (const category of [undefined, null, "uncategorized", "other", "toString", "__proto__"]) {
    assert.throws(() => add({ category }), /분류/);
    assert.throws(() => Memory.applyAutomatic(Memory.emptyRoom(roomKey),
      { text: "자동 기억", category, source }, options()), /분류/);
  }
  for (const reviewStatus of [undefined, null, "approved", "toString", "__proto__"]) {
    assert.throws(() => add({ reviewStatus }), /검토 상태/);
  }
  for (const [key, value] of [["category", "other"], ["reviewStatus", "approved"],
    ["category", undefined], ["reviewStatus", undefined]]) {
    const corrupt = add(); corrupt.items[0][key] = value;
    assert.throws(() => Memory.normalizeRoom(corrupt));
  }
  assert.equal(Memory.CATEGORY_LABELS.uncategorized, "분류 필요");
  assert.ok(Object.isFrozen(Memory.CATEGORY_LABELS));
  assert.ok(Object.isFrozen(Memory.REVIEW_STATUS_LABELS));
});

test("manual editing retains migrated unclassified status but cannot restore it after classification", () => {
  const original = Memory.migrateLegacy("기존 기억", roomKey, options());
  const kept = Memory.applyManual(original, { type: "edit", id: "memory-1", expectedRevision: 1,
    text: "직접 수정한 기존 기억", category: "uncategorized" }, options("unused", 200)).room;
  assert.equal(kept.items[0].category, "uncategorized");
  assert.equal(kept.items[0].reviewStatus, "accepted");
  const classified = Memory.applyManual(kept, { type: "edit", id: "memory-1", expectedRevision: 2,
    text: kept.items[0].text, category: "character", reviewStatus: "needs_review" }, options("unused", 300)).room;
  assert.equal(classified.items[0].category, "character");
  assert.equal(classified.items[0].reviewStatus, "needs_review");
  assert.equal(classified.items[0].revision, 3);
  assert.equal(classified.items[0].origin, "legacy");
  assert.throws(() => Memory.applyManual(classified, { type: "edit", id: "memory-1", expectedRevision: 3,
    text: classified.items[0].text, category: "uncategorized" }, options()), /분류/);
});

test("only accepted memories enter review text regardless of pin or origin", () => {
  let room = Memory.migrateLegacy("이전 승인 기억", roomKey, options("legacy"));
  for (const [index, reviewStatus] of ["pending", "accepted", "needs_review", "rejected"].entries()) {
    room = Memory.applyManual(room, { type: "add", text: `상태 ${reviewStatus}`, category: "event",
      reviewStatus, pinned: reviewStatus !== "accepted" }, options(`status-${index}`, 200 + index)).room;
  }
  assert.equal(Memory.memoryText(room), "이전 승인 기억\n\n상태 accepted");
  const fullPending = add({ text: "x".repeat(Memory.TEXT_LIMIT), reviewStatus: "pending" });
  assert.equal(Memory.memoryText(fullPending), "");
  assert.throws(() => Memory.applyManual(fullPending, { type: "add", text: "x", category: "event" },
    options("too-large")), /12,000/);
});

test("review actions require CAS, allow pinned items, and cannot change other fields", () => {
  const room = add(), snapshot = structuredClone(room);
  const reviewed = Memory.applyManual(room, { type: "review", id: "memory-1", expectedRevision: 1,
    reviewStatus: "needs_review", pinned: false, text: "ignored", category: "event", source: null }, options("unused", 200));
  assert.equal(reviewed.reason, "reviewed");
  assert.equal(reviewed.room.revision, 2);
  assert.deepEqual(reviewed.room.items[0], { ...room.items[0], reviewStatus: "needs_review", revision: 2, updatedAt: 200 });
  assert.deepEqual(room, snapshot);
  assert.equal(Memory.memoryText(reviewed.room), "");
  const noop = Memory.applyManual(reviewed.room, { type: "review", id: "memory-1", expectedRevision: 2,
    reviewStatus: "needs_review" }, options("unused", 300));
  assert.equal(noop.reason, "unchanged");
  assert.deepEqual(noop.room, reviewed.room);
  for (const operation of [{ reviewStatus: "accepted" }, { expectedRevision: 1, reviewStatus: "accepted" },
    { expectedRevision: 2 }, { expectedRevision: 2, reviewStatus: "bad" }]) {
    assert.throws(() => Memory.applyManual(reviewed.room,
      { type: "review", id: "memory-1", ...operation }, options("unused", 300)));
  }
  const accepted = Memory.applyManual(reviewed.room, { type: "review", id: "memory-1", expectedRevision: 2,
    reviewStatus: "accepted" }, options("unused", 300)).room;
  assert.equal(accepted.items[0].pinned, true);
  assert.equal(Memory.memoryText(accepted), room.items[0].text);
});

test("accepted and rejected unpinned records reject automatic content and status replacement", () => {
  for (const [reviewStatus, reason] of [["accepted", "review_required"], ["rejected", "rejected"]]) {
    const room = add({ pinned: false, reviewStatus }), before = structuredClone(room);
    const result = Memory.applyAutomatic(room, { id: "memory-1", expectedRevision: 0,
      text: "자동 덮어쓰기", source: null, category: "invalid", reviewStatus: "pending", actor: "manual" }, options());
    assert.equal(result.reason, reason);
    assert.deepEqual(result.room, before);
    assert.deepEqual(room, before);
  }
});

test("automatic changes to pending or needs-review items always return to pending", () => {
  const room = add({ pinned: false, reviewStatus: "needs_review" });
  const result = Memory.applyAutomatic(room, { id: "memory-1", expectedRevision: 1,
    text: room.items[0].text, source, category: "situation", reviewStatus: "accepted", pinned: true }, options("unused", 200));
  assert.equal(result.changed, true);
  assert.equal(result.room.items[0].reviewStatus, "pending");
  assert.equal(result.room.items[0].category, "situation");
  assert.equal(result.room.items[0].pinned, false);
  assert.equal(result.room.items[0].origin, "manual");
  assert.equal(result.room.items[0].revision, 2);
  assert.equal(Memory.memoryText(result.room), "");
  const noop = Memory.applyAutomatic(result.room, { id: "memory-1", expectedRevision: 2,
    text: room.items[0].text, source, reviewStatus: "accepted" }, options("unused", 300));
  assert.equal(noop.reason, "unchanged");
  assert.deepEqual(noop.room, result.room);
  const sameContent = add({ pinned: false, reviewStatus: "needs_review" });
  assert.equal(Memory.applyAutomatic(sameContent, { id: "memory-1", expectedRevision: 1,
    text: sameContent.items[0].text, source }, options()).room.items[0].reviewStatus, "pending");
});

test("approval after extraction started blocks its stale automatic result without losing approved text", () => {
  const pending = Memory.applyAutomatic(Memory.emptyRoom(roomKey),
    { text: "검토할 후보", category: "character", source }, options()).room;
  const accepted = Memory.applyManual(pending, { type: "review", id: "memory-1", expectedRevision: 1,
    reviewStatus: "accepted" }, options("unused", 200)).room;
  const delayed = Memory.applyAutomatic(accepted, { id: "memory-1", expectedRevision: 1,
    text: "나중에 도착한 다른 내용", category: "event", source: { ...source, version: 3 } }, options("unused", 300));
  assert.equal(delayed.reason, "review_required");
  assert.deepEqual(delayed.room, accepted);
  assert.equal(Memory.memoryText(delayed.room), "검토할 후보");
  assert.equal(accepted.items[0].origin, "automatic");
});
