/* One-use, in-memory routing from the extension page to an already open profile editor.
   This service never saves a Zeta profile, opens a page, reads keys or persists draft text. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports
    ? require("./character-profile-core.js") : root.ZetaCharacterProfileCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterProfileService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";
  const TYPES = Object.freeze(["ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_APPLY"]);
  const TTL_MS = 120000;
  const MAX_PREVIEWS = 20;
  const messages = Object.freeze({
    SENDER: "확장의 프롬프트·이미지 생성 화면에서 다시 실행해 주세요.",
    TARGET: "같은 크롬 창의 제타 대화 메뉴에서 ‘대화 프로필’을 누르고 추가 또는 편집 창을 열어 주세요. 확장을 갱신했다면 제타 탭도 새로고침해 주세요.",
    MULTIPLE: "대화 프로필 편집창이 여러 탭에 열려 있습니다. 적용할 편집창 하나만 남긴 뒤 다시 준비해 주세요.",
    DISCOVERY: "열린 프로필 입력창을 확인하지 못했습니다. 제타 편집창을 확인한 뒤 다시 준비해 주세요.",
    WINDOW: "프로필을 준비한 크롬 창이 바뀌었습니다. 같은 창에서 다시 준비해 주세요.",
    DATA: "프로필에 넣을 이름과 설명을 확인해 주세요. 빈 항목은 기존 입력을 유지하며, 두 항목이 모두 비어 있으면 적용하지 않습니다.",
    LIMIT: "열린 프로필 입력칸의 글자 수 한도를 초과했습니다. 미리보기에서 내용을 조정해 주세요. 내용을 자동으로 자르지 않습니다.",
    EXPIRED: "프로필 적용 준비가 만료되었거나 이미 사용되었습니다. 다시 준비해 주세요.",
    CHANGED: "준비한 뒤 프로필 입력 내용이나 편집창이 바뀌었습니다. 현재 입력을 확인하고 다시 준비해 주세요.",
    APPLY: "적용 결과를 확인하지 못했습니다. 열린 제타 프로필을 직접 확인한 뒤 다시 준비해 주세요.",
    BUSY: "프로필 적용 작업을 처리 중입니다. 완료된 뒤 다시 눌러 주세요."
  });
  class CharacterProfileError extends Error {
    constructor(code) { super(messages[code]); this.name = "CharacterProfileError"; this.code = code; }
  }
  const fail = code => { throw new CharacterProfileError(code); };
  const plain = value => !!value && typeof value === "object" && !Array.isArray(value);
  const id = value => Number.isSafeInteger(value) && value >= 0;
  const tokenValue = value => typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value);
  function safeError(error) {
    const code = error instanceof CharacterProfileError && Object.hasOwn(messages, error.code) ? error.code : "APPLY";
    return { code, message: messages[code] };
  }
  function owner(sender, extensionId) {
    if (!extensionId || sender?.id !== extensionId || (sender.frameId !== undefined && sender.frameId !== 0)
      || !id(sender?.tab?.id) || !id(sender.tab.windowId)) fail("SENDER");
    try {
      const url = new URL(sender.url);
      if (url.protocol !== "chrome-extension:" || url.hostname !== extensionId || url.pathname !== "/options.html"
        || url.search || url.username || url.password || url.port) fail("SENDER");
    } catch { fail("SENDER"); }
    return { tabId: sender.tab.id, windowId: sender.tab.windowId };
  }
  function editorMetadata(value) {
    const keys = ["documentToken", "revisionToken", "name", "descriptionChars", "nameMaxLength", "descriptionMaxLength"];
    if (!plain(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))
      || !tokenValue(value.documentToken) || !tokenValue(value.revisionToken)
      || typeof value.name !== "string" || value.name.length > 1000 || /[\r\n\u0000]/.test(value.name)
      || !Number.isSafeInteger(value.descriptionChars) || value.descriptionChars < 0 || value.descriptionChars > 100000
      || !Number.isSafeInteger(value.nameMaxLength) || value.nameMaxLength < 1 || value.nameMaxLength > 1000
      || !Number.isSafeInteger(value.descriptionMaxLength) || value.descriptionMaxLength < 1 || value.descriptionMaxLength > 1000) fail("DISCOVERY");
    return { ...value, nameMaxLength: Math.min(value.nameMaxLength, 100) };
  }
  function createService({ chromeApi = globalThis.chrome, now = Date.now,
    randomUUID = () => globalThis.crypto.randomUUID(), probeTimeoutMs = 3000, fillTimeoutMs = 3000 } = {}) {
    if (![probeTimeoutMs, fillTimeoutMs].every(value => Number.isFinite(value) && value > 0)) throw new TypeError("프로필 대기 시간은 양수여야 합니다.");
    const previews = new Map(), busy = new Set();
    async function bounded(operation, timeoutMs, code) {
      let timer;
      try {
        return await Promise.race([Promise.resolve().then(operation), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new CharacterProfileError(code)), timeoutMs);
        })]);
      } finally { clearTimeout(timer); }
    }
    function prune() {
      const time = now();
      for (const [token, entry] of previews) if (time < entry.createdAt || time - entry.createdAt >= TTL_MS) previews.delete(token);
    }
    async function inspect(source) {
      prune();
      for (const [token, entry] of previews) if (entry.ownerTabId === source.tabId) previews.delete(token);
      let tabs;
      try { tabs = await bounded(() => chromeApi.tabs.query({ currentWindow: true }), probeTimeoutMs, "DISCOVERY"); }
      catch { fail("DISCOVERY"); }
      if (!Array.isArray(tabs) || tabs.length > 300 || tabs.some(tab => !id(tab?.id) || !id(tab.windowId))) fail("DISCOVERY");
      if (!tabs.length || tabs.some(tab => tab.windowId !== source.windowId)) fail("WINDOW");
      const candidates = await Promise.all(tabs.filter(tab => tab.id !== source.tabId).map(async tab => {
        let reply;
        try {
          reply = await bounded(() => chromeApi.tabs.sendMessage(tab.id, { type: "ZETA_PROFILE_EDITOR_PROBE" }), probeTimeoutMs, "DISCOVERY");
        } catch (error) {
          if (error instanceof CharacterProfileError) throw error;
          return null; // Unrelated tabs normally have no matching content script.
        }
        if (reply == null) return null;
        if (reply.ok !== true) {
          if (reply.code === "MULTIPLE") fail("MULTIPLE");
          fail("DISCOVERY");
        }
        return { tabId: tab.id, editor: editorMetadata(reply.editor) };
      }));
      const found = candidates.filter(Boolean);
      if (!found.length) fail("TARGET");
      if (found.length !== 1) fail("MULTIPLE");
      const target = found[0];
      let token;
      try { token = randomUUID(); } catch { fail("DISCOVERY"); }
      if (!tokenValue(token) || previews.has(token)) fail("DISCOVERY");
      while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
      previews.set(token, { ...target, ownerTabId: source.tabId, windowId: source.windowId, createdAt: now() });
      const { name, descriptionChars, nameMaxLength, descriptionMaxLength } = target.editor;
      return { target: { token, tabId: target.tabId, label: `열린 대화 프로필 · ${name || "이름 없음"}`,
        name, descriptionChars, nameMaxLength, descriptionMaxLength } };
    }
    async function apply(message, source) {
      prune();
      if (!tokenValue(message.token)) fail("EXPIRED");
      const entry = previews.get(message.token);
      if (!entry || entry.ownerTabId !== source.tabId || entry.windowId !== source.windowId) fail("EXPIRED");
      // Consume before any asynchronous operation; neither duplicate clicks nor retries reuse it.
      previews.delete(message.token);
      let draft;
      try { draft = Core.normalizeDraft(message.draft); } catch { fail("DATA"); }
      if (!plain(draft) || typeof draft.name !== "string" || typeof draft.description !== "string") fail("DATA");
      if (draft.name.length > entry.editor.nameMaxLength || draft.description.length > entry.editor.descriptionMaxLength) fail("LIMIT");
      let tab;
      try { tab = await bounded(() => chromeApi.tabs.get(entry.tabId), probeTimeoutMs, "WINDOW"); }
      catch { fail("WINDOW"); }
      if (tab?.id !== entry.tabId || tab.windowId !== entry.windowId) fail("WINDOW");
      let reply;
      try {
        reply = await bounded(() => chromeApi.tabs.sendMessage(entry.tabId, { type: "ZETA_PROFILE_EDITOR_FILL",
          documentToken: entry.editor.documentToken, revisionToken: entry.editor.revisionToken,
          draft: { name: draft.name, description: draft.description } }), fillTimeoutMs, "APPLY");
      } catch { fail("APPLY"); }
      if (reply?.ok !== true || reply.applied !== true || reply.saved !== false) {
        if (["CHANGED", "TARGET", "EXPIRED"].includes(reply?.code)) fail("CHANGED");
        if (reply?.code === "LIMIT") fail("LIMIT");
        fail("APPLY");
      }
      return { applied: true, saved: false };
    }
    async function handle(message, sender) {
      const source = owner(sender, chromeApi?.runtime?.id);
      if (!TYPES.includes(message?.type)) fail("SENDER");
      if (busy.has(source.tabId)) fail("BUSY");
      busy.add(source.tabId);
      try { return message.type === TYPES[0] ? await inspect(source) : await apply(message, source); }
      finally { busy.delete(source.tabId); }
    }
    return Object.freeze({ handle });
  }
  return Object.freeze({ TYPES, TTL_MS, createService, safeError, CharacterProfileError });
});
