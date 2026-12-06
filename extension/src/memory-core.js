/* Item-level local memories. Pure validation and update rules; no browser or AI calls. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMemoryCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SCHEMA_VERSION = 3;
  const STORAGE_PREFIX = "zetaProbe.memory.v3.";
  const PREVIOUS_STORAGE_PREFIX = "zetaProbe.memory.v2.";
  const LEGACY_STORAGE_PREFIX = "zetaProbe.memory.v1.";
  const CATEGORY_LABELS = Object.freeze({ character: "인물 설정", relationship: "관계", event: "사건",
    promise: "약속", situation: "현재 상황", uncategorized: "분류 필요" });
  const REVIEW_STATUS_LABELS = Object.freeze({ pending: "검토 대기", accepted: "채택",
    needs_review: "재검토 필요", rejected: "거절" });
  const TEXT_LIMIT = 12000;
  const MAX_ITEMS = 100;
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const integer = (value, minimum = 0) => Number.isSafeInteger(value) && value >= minimum;

  function identifier(value, maxLength, label) {
    if (typeof value !== "string" || !value.trim() || value.length > maxLength
      || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`${label}이 올바르지 않습니다.`);
    return value;
  }

  function normalizeRoomKey(value) {
    const key = identifier(value, 2048, "방 식별자");
    try { encodeURIComponent(key); } catch { throw new Error("방 식별자를 저장 키로 변환하지 못했습니다."); }
    return key;
  }

  function storageKey(roomKey) { return STORAGE_PREFIX + encodeURIComponent(normalizeRoomKey(roomKey)); }
  function previousStorageKey(roomKey) { return PREVIOUS_STORAGE_PREFIX + encodeURIComponent(normalizeRoomKey(roomKey)); }
  function legacyStorageKey(roomKey) { return LEGACY_STORAGE_PREFIX + encodeURIComponent(normalizeRoomKey(roomKey)); }

  function normalizeCategory(value, allowUncategorized = false) {
    if (typeof value !== "string" || !own(CATEGORY_LABELS, value)
      || (value === "uncategorized" && !allowUncategorized)) {
      throw new Error("기억 분류를 인물 설정·관계·사건·약속·현재 상황 중에서 선택해 주세요.");
    }
    return value;
  }

  function normalizeReviewStatus(value) {
    if (typeof value !== "string" || !own(REVIEW_STATUS_LABELS, value)) {
      throw new Error("기억 검토 상태가 올바르지 않습니다.");
    }
    return value;
  }

  function normalizeText(value, allowEmpty = false) {
    if (typeof value !== "string") throw new Error("기억 내용은 문자열이어야 합니다.");
    const text = value.replace(/\r\n?/g, "\n").trim();
    if (!allowEmpty && !text) throw new Error("기억 내용을 입력해 주세요.");
    if ([...text].length > TEXT_LIMIT) throw new Error("기억 내용은 12,000자 이내로 입력해 주세요.");
    return text;
  }

  function normalizeSource(value, roomKey) {
    if (value === null) return null;
    if (!object(value) || value.roomKey !== roomKey) throw new Error("기억 출처의 방이 일치하지 않습니다.");
    const messageId = identifier(value.messageId, 512, "출처 메시지 ID");
    if (!integer(value.version, 1)) throw new Error("출처 메시지의 관찰 버전이 올바르지 않습니다.");
    if (typeof value.hash !== "string" || !/^[a-f0-9]{8}$/i.test(value.hash)) {
      throw new Error("출처 메시지의 본문 지문이 올바르지 않습니다.");
    }
    const variantKey = value.variantKey == null ? null : identifier(value.variantKey, 512, "출처 답변 후보");
    const observationId = identifier(value.observationId, 256, "출처 관찰 세션");
    return { roomKey, messageId, version: value.version, hash: value.hash.toLowerCase(), variantKey, observationId };
  }

  function assertCapacity(items) {
    if (items.length > MAX_ITEMS) throw new Error("한 방에는 기억을 100개까지 저장할 수 있습니다.");
    if ([...items.map(item => item.text).join("\n\n")].length > TEXT_LIMIT) {
      throw new Error("이 방의 기억 전체는 항목 사이 줄바꿈을 포함해 12,000자 이내여야 합니다.");
    }
  }

  function emptyRoom(roomKey) {
    return { schemaVersion: SCHEMA_VERSION, roomKey: normalizeRoomKey(roomKey), revision: 0, items: [] };
  }

  function normalizeStoredRoom(value, roomKey, schemaVersion) {
    roomKey = normalizeRoomKey(roomKey);
    if (!object(value) || value.schemaVersion !== schemaVersion || value.roomKey !== roomKey
      || !integer(value.revision) || !Array.isArray(value.items)) {
      throw new Error("저장된 기억 형식이 올바르지 않습니다. 기존 데이터를 덮어쓰지 않았습니다.");
    }
    const ids = new Set();
    const items = value.items.map(item => {
      if (!object(item)) throw new Error("저장된 기억 항목이 올바르지 않습니다.");
      const id = identifier(item.id, 128, "기억 ID");
      if (ids.has(id)) throw new Error("저장된 기억 ID가 중복됩니다.");
      ids.add(id);
      if (typeof item.pinned !== "boolean" || !integer(item.revision, 1)
        || item.revision > value.revision || !integer(item.createdAt) || !integer(item.updatedAt)
        || item.updatedAt < item.createdAt || !["manual", "automatic", "legacy"].includes(item.origin)) {
        throw new Error("저장된 기억의 고정 여부·버전·시각 정보가 올바르지 않습니다.");
      }
      const text = normalizeText(item.text);
      const source = normalizeSource(item.source, roomKey);
      // Mutation paths may normalize new input, but reading a stored pinned item
      // must not silently rewrite its existing text or provenance.
      if (text !== item.text || (source && (source.hash !== item.source.hash
        || !own(item.source, "variantKey")))) {
        throw new Error("저장된 기억의 텍스트·출처 형식이 올바르지 않습니다. 기존 데이터를 보존했습니다.");
      }
      return { id, text, pinned: item.pinned,
        source, revision: item.revision,
        createdAt: item.createdAt, updatedAt: item.updatedAt, origin: item.origin,
        category: schemaVersion === 2 ? "uncategorized" : normalizeCategory(item.category, true),
        reviewStatus: schemaVersion === 2 ? "accepted" : normalizeReviewStatus(item.reviewStatus) };
    });
    assertCapacity(items);
    return { schemaVersion: SCHEMA_VERSION, roomKey, revision: value.revision, items };
  }

  function normalizeRoom(value, roomKey = value?.roomKey) {
    return normalizeStoredRoom(value, roomKey, SCHEMA_VERSION);
  }

  function migrateV2(value, roomKey = value?.roomKey) {
    // Add metadata without changing the previous IDs, contents, provenance or counters.
    // Existing memories stay active until the user explicitly reviews them.
    return normalizeStoredRoom(value, roomKey, 2);
  }

  function memoryText(room) {
    return normalizeRoom(room).items.filter(item => item.reviewStatus === "accepted")
      .map(item => item.text).join("\n\n");
  }

  function context(options = {}) {
    const now = options.now ?? Date.now();
    if (!integer(now)) throw new Error("기억 저장 시각이 올바르지 않습니다.");
    const idFactory = options.idFactory ?? (() => globalThis.crypto.randomUUID());
    if (typeof idFactory !== "function") throw new Error("기억 ID 생성기를 확인해 주세요.");
    return { now, idFactory };
  }

  function increment(value) {
    if (!integer(value + 1)) throw new Error("기억 버전을 더 증가시킬 수 없습니다.");
    return value + 1;
  }

  function createItem(room, text, pinned, source, origin, category, reviewStatus, options) {
    const id = identifier(options.idFactory(), 128, "새 기억 ID");
    if (room.items.some(item => item.id === id)) throw new Error("새 기억 ID가 기존 항목과 중복됩니다.");
    return { id, text, pinned, source, category, reviewStatus, revision: 1,
      createdAt: options.now, updatedAt: options.now, origin };
  }

  function unchanged(room, reason) { return { room, changed: false, reason }; }

  function changed(room, items, reason) {
    assertCapacity(items);
    return { room: { ...room, revision: increment(room.revision), items }, changed: true, reason };
  }

  function sameSource(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  function updateItem(item, values, now) {
    return { ...item, ...values, revision: increment(item.revision), updatedAt: Math.max(now, item.updatedAt) };
  }

  function migrateLegacy(value, roomKey, options) {
    const room = emptyRoom(roomKey);
    const text = normalizeText(value, true);
    if (!text) return room;
    const item = createItem(room, text, true, null, "legacy", "uncategorized", "accepted", context(options));
    // Keep the entire old text together: splitting lines would invent fact boundaries.
    return { ...room, revision: 1, items: [item] };
  }

  function applyManual(value, operation, options) {
    const room = normalizeRoom(value);
    if (!object(operation) || !["add", "edit", "pin", "review", "delete"].includes(operation.type)) {
      throw new Error("기억 변경 작업이 올바르지 않습니다.");
    }
    const clock = context(options);
    if (operation.type === "add") {
      const text = normalizeText(operation.text);
      const pinned = own(operation, "pinned") ? operation.pinned : true;
      if (typeof pinned !== "boolean") throw new Error("고정 여부는 참 또는 거짓이어야 합니다.");
      const source = own(operation, "source") ? normalizeSource(operation.source, room.roomKey) : null;
      const category = normalizeCategory(operation.category);
      const reviewStatus = own(operation, "reviewStatus") ? normalizeReviewStatus(operation.reviewStatus) : "accepted";
      const item = createItem(room, text, pinned, source, "manual", category, reviewStatus, clock);
      return changed(room, [...room.items, item], "created");
    }
    const id = identifier(operation.id, 128, "기억 ID");
    const index = room.items.findIndex(item => item.id === id), item = room.items[index];
    if (!item) throw new Error("기억 항목이 없습니다. 목록을 새로 불러와 주세요.");
    if (!integer(operation.expectedRevision, 1) || operation.expectedRevision !== item.revision) {
      throw new Error("다른 화면에서 기억이 변경되었습니다. 목록을 새로 불러온 뒤 다시 시도해 주세요.");
    }
    if (operation.type === "delete") return changed(room, room.items.filter(entry => entry.id !== id), "deleted");
    const pinned = operation.type !== "review" && own(operation, "pinned") ? operation.pinned : item.pinned;
    if (typeof pinned !== "boolean" || (operation.type === "pin" && !own(operation, "pinned"))) {
      throw new Error("고정 여부는 참 또는 거짓이어야 합니다.");
    }
    const text = operation.type === "edit" ? normalizeText(operation.text) : item.text;
    const source = operation.type === "edit" && own(operation, "source")
      ? normalizeSource(operation.source, room.roomKey) : item.source;
    const category = operation.type === "edit" && own(operation, "category")
      ? normalizeCategory(operation.category, item.category === "uncategorized") : item.category;
    const reviewStatus = operation.type === "review" || (operation.type === "edit" && own(operation, "reviewStatus"))
      ? normalizeReviewStatus(operation.reviewStatus) : item.reviewStatus;
    if (text === item.text && pinned === item.pinned && sameSource(source, item.source)
      && category === item.category && reviewStatus === item.reviewStatus) return unchanged(room, "unchanged");
    const items = room.items.slice();
    items[index] = updateItem(item, { text, pinned, source, category, reviewStatus }, clock.now);
    return changed(room, items, operation.type === "pin" ? pinned ? "pinned" : "unpinned"
      : operation.type === "review" ? "reviewed" : "updated");
  }

  function applyAutomatic(value, patch, options) {
    const room = normalizeRoom(value);
    if (!object(patch)) throw new Error("자동 기억 갱신 내용이 올바르지 않습니다.");
    let index = -1;
    if (own(patch, "id")) {
      const id = identifier(patch.id, 128, "기억 ID");
      index = room.items.findIndex(item => item.id === id);
      if (index === -1) return unchanged(room, "missing");
      const item = room.items[index];
      // Protection is checked against the latest stored item, before reading incoming
      // text/source/category/status values. An automatic payload cannot unpin or edit it.
      if (item.pinned) return unchanged(room, "pinned");
      if (item.reviewStatus === "rejected") return unchanged(room, "rejected");
      // Keep approved text active. Replacing it requires a separate proposal flow.
      if (item.reviewStatus === "accepted") return unchanged(room, "review_required");
      if (!integer(patch.expectedRevision, 1) || patch.expectedRevision !== item.revision) return unchanged(room, "stale");
    }
    const text = normalizeText(patch.text);
    const source = normalizeSource(patch.source, room.roomKey);
    if (!source) throw new Error("자동으로 저장하는 기억에는 출처 메시지가 필요합니다.");
    const category = index === -1 || own(patch, "category")
      ? normalizeCategory(patch.category, index !== -1 && room.items[index].category === "uncategorized")
      : room.items[index].category;
    if (room.items.some((item, position) => position !== index && item.text === text)) return unchanged(room, "duplicate");
    const clock = context(options);
    if (index === -1) {
      // Caller-supplied approval, pinned, actor, origin and timestamps never control this path.
      const item = createItem(room, text, false, source, "automatic", category, "pending", clock);
      return changed(room, [...room.items, item], "created");
    }
    const item = room.items[index];
    if (text === item.text && sameSource(source, item.source) && category === item.category
      && item.reviewStatus === "pending") return unchanged(room, "unchanged");
    const items = room.items.slice();
    items[index] = updateItem(item, { text, source, category, reviewStatus: "pending" }, clock.now);
    return changed(room, items, "updated");
  }

  return Object.freeze({ SCHEMA_VERSION, STORAGE_PREFIX, PREVIOUS_STORAGE_PREFIX, LEGACY_STORAGE_PREFIX,
    CATEGORY_LABELS, REVIEW_STATUS_LABELS, TEXT_LIMIT, MAX_ITEMS,
    storageKey, previousStorageKey, legacyStorageKey, emptyRoom, normalizeRoom, normalizeText, normalizeSource,
    migrateV2, migrateLegacy, memoryText, applyManual, applyAutomatic });
});
