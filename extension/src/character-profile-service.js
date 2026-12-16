/* One-use, in-memory routing to a profile editor, optionally opening it through
   observed page controls. Never saves/selects a profile, reads keys or persists text. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports
    ? require("./character-profile-core.js") : root.ZetaCharacterProfileCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterProfileService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";
  const TYPES = Object.freeze(["ZETA_PROFILE_EDITOR_INSPECT", "ZETA_PROFILE_EDITOR_APPLY", "ZETA_PROFILE_EDITOR_OPEN"]);
  const NAVIGATION_KINDS = Object.freeze(["enter-room", "scroll-scene", "open-menu", "open-profiles", "edit-profile", "add-profile"]);
  const TTL_MS = 120000;
  const MAX_PREVIEWS = 20;
  const messages = Object.freeze({
    SENDER: "확장의 캐릭터 작업 화면에서 다시 실행해 주세요.",
    TARGET: "같은 Chrome 창에서 제타 플롯이나 채팅방을 열어 주세요. 첫 장면이라면 맨 아래로 내려 프로필 선택창이 보일 때 ‘제타에 적용’을 다시 눌러 주세요.",
    MULTIPLE: "적용할 화면이나 프로필이 여러 개입니다. 원하는 카드의 연필을 눌러 편집창 하나만 연 뒤 ‘제타에 적용’을 다시 눌러 주세요.",
    DISCOVERY: "열린 프로필 입력창을 확인하지 못했습니다. 제타 편집창을 확인한 뒤 ‘적용 대상 확인’을 다시 눌러 주세요.",
    WINDOW: "프로필을 확인한 크롬 창이 바뀌었습니다. 같은 창에서 ‘적용 대상 확인’을 다시 눌러 주세요.",
    DATA: "프로필에 넣을 이름과 설명을 확인해 주세요. 빈 항목은 기존 입력을 유지하며, 두 항목이 모두 비어 있으면 적용하지 않습니다.",
    LIMIT: "열린 프로필 입력칸의 글자 수 한도를 초과했습니다. 미리보기에서 내용을 조정해 주세요. 내용을 자동으로 자르지 않습니다.",
    EXPIRED: "확인한 적용 대상이 만료되었거나 이미 사용되었습니다. ‘적용 대상 확인’을 다시 눌러 주세요.",
    CHANGED: "확인한 뒤 프로필 입력 내용이나 편집창이 바뀌었습니다. 현재 입력을 확인하고 ‘적용 대상 확인’을 다시 눌러 주세요.",
    DIFFERENT: "참고 자료와 다른 작품에서 대화가 시작될 수 있어 중단했습니다. 대상 작품을 확인하거나 원하는 편집창을 직접 열어 주세요.",
    CONFIRM: "작품이 일치하는지 확인되지 않았습니다. ‘제타에 적용’을 다시 눌러 탭과 기존 이름을 확인해 주세요.",
    APPLY: "적용 결과를 확인하지 못했습니다. 열린 제타 프로필을 직접 확인한 뒤 ‘적용 대상 확인’을 다시 눌러 주세요.",
    BUSY: "프로필 적용 작업을 처리 중입니다. 완료된 뒤 다시 눌러 주세요.",
    NAVIGATION: "프로필 편집창을 자동으로 열지 못했습니다. 첫 장면이라면 맨 아래로 내려 주세요. 원하는 카드의 연필 또는 ‘대화 프로필 추가’를 눌러 편집창을 연 뒤 다시 적용해 주세요. 저장·선택은 하지 않았습니다."
  });
  class CharacterProfileError extends Error {
    constructor(code) { super(messages[code]); this.name = "CharacterProfileError"; this.code = code; }
  }
  const fail = code => { throw new CharacterProfileError(code); };
  const plain = value => !!value && typeof value === "object" && !Array.isArray(value);
  const id = value => Number.isSafeInteger(value) && value >= 0;
  const tokenValue = value => typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value);
  const plotId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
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
    if (plotId(value?.plotId)) keys.push("plotId");
    if (!plain(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))
      || !tokenValue(value.documentToken) || !tokenValue(value.revisionToken)
      || typeof value.name !== "string" || value.name.length > 1000 || /[\r\n\u0000]/.test(value.name)
      || !Number.isSafeInteger(value.descriptionChars) || value.descriptionChars < 0 || value.descriptionChars > 100000
      || !Number.isSafeInteger(value.nameMaxLength) || value.nameMaxLength < 1 || value.nameMaxLength > 1000
      || !Number.isSafeInteger(value.descriptionMaxLength) || value.descriptionMaxLength < 1 || value.descriptionMaxLength > 1000) fail("DISCOVERY");
    return { ...value, nameMaxLength: Math.min(value.nameMaxLength, 100) };
  }
  function navigationMetadata(value) {
    const keys = ["documentToken", "actionToken", "kind", "label"];
    if (plotId(value?.plotId)) keys.push("plotId");
    if (!plain(value) || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))
      || !tokenValue(value.documentToken) || !tokenValue(value.actionToken) || !NAVIGATION_KINDS.includes(value.kind)
      || typeof value.label !== "string" || !value.label.trim() || value.label.length > 200 || /[\u0000-\u001f\u007f]/.test(value.label)) fail("DISCOVERY");
    return { ...value };
  }
  function createService({ chromeApi = globalThis.chrome, now = Date.now,
    randomUUID = () => globalThis.crypto.randomUUID(), probeTimeoutMs = 3000, fillTimeoutMs = 3000,
    navigationTimeoutMs = 15000, navigationPollMs = 150 } = {}) {
    if (![probeTimeoutMs, fillTimeoutMs, navigationTimeoutMs, navigationPollMs].every(value => Number.isFinite(value) && value > 0)) throw new TypeError("프로필 대기 시간은 양수여야 합니다.");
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
    function clearOwnerPreviews(source) {
      prune();
      for (const [token, entry] of previews) if (entry.ownerTabId === source.tabId) previews.delete(token);
    }
    async function tabsFor(source, timeout = probeTimeoutMs) {
      let tabs;
      try { tabs = await bounded(() => chromeApi.tabs.query({ currentWindow: true }), timeout, "DISCOVERY"); }
      catch { fail("DISCOVERY"); }
      if (!Array.isArray(tabs) || tabs.length > 300 || tabs.some(tab => !id(tab?.id) || !id(tab.windowId))) fail("DISCOVERY");
      if (!tabs.length || tabs.some(tab => tab.windowId !== source.windowId)) fail("WINDOW");
      return tabs.filter(tab => tab.id !== source.tabId);
    }
    async function probe(tabId, navigation = false, timeout = probeTimeoutMs, beginOpen = false) {
      let reply;
      try {
        reply = await bounded(() => chromeApi.tabs.sendMessage(tabId, {
          type: navigation ? "ZETA_PROFILE_NAV_PROBE" : "ZETA_PROFILE_EDITOR_PROBE",
          ...(navigation && beginOpen ? { beginOpen: true } : {})
        }), timeout, "DISCOVERY");
      } catch (error) {
        if (error instanceof CharacterProfileError) throw error;
        return null; // Unrelated tabs and a navigating document may have no receiver.
      }
      if (reply == null) return null;
      if (reply.ok !== true) {
        if (reply.code === "MULTIPLE") fail("MULTIPLE");
        if (navigation && reply.code === "CHANGED") fail("CHANGED");
        fail(navigation ? "NAVIGATION" : "DISCOVERY");
      }
      return navigation ? { tabId, navigation: navigationMetadata(reply.navigation) }
        : { tabId, editor: editorMetadata(reply.editor) };
    }
    function unique(candidates, required = false) {
      const found = candidates.filter(Boolean);
      if (!found.length) { if (required) fail("TARGET"); return null; }
      if (found.length !== 1) fail("MULTIPLE");
      return found[0];
    }
    function preview(target, source, tab) {
      let token;
      try { token = randomUUID(); } catch { fail("DISCOVERY"); }
      if (!tokenValue(token) || previews.has(token)) fail("DISCOVERY");
      while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
      const tabIndex = id(tab?.index) ? tab.index : undefined;
      const matched = !!source.plotId && source.plotId === target.editor.plotId;
      previews.set(token, { ...target, matched, tabIndex, ownerTabId: source.tabId, windowId: source.windowId, createdAt: now() });
      const { name, descriptionChars, nameMaxLength, descriptionMaxLength } = target.editor;
      return { target: { token, tabId: target.tabId, label: `열린 대화 프로필 · ${name || "이름 없음"}`,
        ...(tabIndex !== undefined ? { tabIndex } : {}), ...(target.editor.plotId ? { plotId: target.editor.plotId } : {}),
        name, descriptionChars, nameMaxLength, descriptionMaxLength } };
    }
    async function inspect(source) {
      clearOwnerPreviews(source);
      const tabs = await tabsFor(source);
      const target = unique(await Promise.all(tabs.map(tab => probe(tab.id))), true);
      return preview(target, source, tabs.find(tab => tab.id === target.tabId));
    }
    async function checkTab(tabId, source, timeout = probeTimeoutMs) {
      let tab;
      try { tab = await bounded(() => chromeApi.tabs.get(tabId), timeout, "WINDOW"); }
      catch { fail("WINDOW"); }
      if (tab?.id !== tabId || tab.windowId !== source.windowId) fail("WINDOW");
      return tab;
    }
    async function open(source) {
      clearOwnerPreviews(source);
      // Use a wall-clock deadline independent of preview expiry's injectable clock.
      const deadline = Date.now() + navigationTimeoutMs;
      const remaining = () => { const ms = deadline - Date.now(); if (ms <= 0) fail("NAVIGATION"); return ms; };
      const budget = () => Math.min(probeTimeoutMs, remaining());
      const tabs = await tabsFor(source, budget());
      const existing = unique(await Promise.all(tabs.map(tab => probe(tab.id, false, budget()))));
      if (existing) {
        return preview(existing, source, await checkTab(existing.tabId, source, budget()));
      }
      // A new user click may reuse the same chooser after the previous editor closed.
      let next = unique(await Promise.all(tabs.map(tab => probe(tab.id, true, budget(), true))), true);
      let awaitingEditor = false, scrolledScene = false;
      const tabId = next.tabId, visited = new Set();
      for (;;) {
        await checkTab(tabId, source, budget());
        const editor = await probe(tabId, false, budget());
        if (editor) {
          return preview(editor, source, await checkTab(tabId, source, budget()));
        }
        if (!next && !awaitingEditor) next = await probe(tabId, true, budget());
        // The frame can re-render the scroll button while the chooser mounts.
        // Even a fresh token must not scroll a second time on the same open.
        if (scrolledScene && next?.navigation.kind === "scroll-scene") next = null;
        if (next) {
          if (source.plotId && next.navigation.plotId && source.plotId !== next.navigation.plotId) fail("DIFFERENT");
          const { documentToken, actionToken } = next.navigation;
          const actionKey = `${documentToken}:${actionToken}`;
          if (!visited.has(actionKey)) {
            if (visited.size >= 8) fail("NAVIGATION");
            // Consume before sending: page unloads can lose the acknowledgement.
            // A missing reply is followed only by probes, never by another click.
            visited.add(actionKey);
            if (next.navigation.kind === "scroll-scene") scrolledScene = true;
            // The chooser can remain mounted in the child frame behind the
            // top-level editor. Never click a second card while it is opening.
            awaitingEditor = ["edit-profile", "add-profile"].includes(next.navigation.kind);
            await checkTab(tabId, source, budget());
            let reply;
            try {
              reply = await bounded(() => chromeApi.tabs.sendMessage(tabId, {
                type: "ZETA_PROFILE_NAV_STEP", documentToken, actionToken
              }), budget(), "NAVIGATION");
            } catch { /* The document may have navigated; verify the next visible state. */ }
            if (reply != null && (reply.ok !== true || reply.navigated !== true)) {
              if (reply.code === "MULTIPLE") fail("MULTIPLE");
              if (reply.code === "CHANGED") fail("CHANGED");
              fail("NAVIGATION");
            }
          }
        }
        next = null;
        await new Promise(resolve => setTimeout(resolve, Math.min(navigationPollMs, remaining())));
      }
    }
    async function apply(message, source) {
      prune();
      if (!tokenValue(message.token)) fail("EXPIRED");
      const entry = previews.get(message.token);
      if (!entry || entry.ownerTabId !== source.tabId || entry.windowId !== source.windowId) fail("EXPIRED");
      // Consume before any asynchronous operation; neither duplicate clicks nor retries reuse it.
      previews.delete(message.token);
      // An older options page must never fill an unverified destination silently.
      if (!entry.matched && message.confirmed !== true) fail("CONFIRM");
      let draft;
      try { draft = Core.normalizeDraft(message.draft); } catch { fail("DATA"); }
      if (!plain(draft) || typeof draft.name !== "string" || typeof draft.description !== "string") fail("DATA");
      if (draft.name.length > entry.editor.nameMaxLength || draft.description.length > entry.editor.descriptionMaxLength) fail("LIMIT");
      const tab = await checkTab(entry.tabId, source);
      if (entry.tabIndex !== undefined && entry.tabIndex !== tab.index) fail("CHANGED");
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
      if (plotId(message.sourcePlotId)) source.plotId = message.sourcePlotId;
      if (busy.has(source.tabId)) fail("BUSY");
      busy.add(source.tabId);
      try {
        if (message.type === "ZETA_PROFILE_EDITOR_INSPECT") return await inspect(source);
        if (message.type === "ZETA_PROFILE_EDITOR_OPEN") return await open(source);
        return await apply(message, source);
      }
      finally { busy.delete(source.tabId); }
    }
    return Object.freeze({ handle });
  }
  return Object.freeze({ TYPES, TTL_MS, createService, safeError, CharacterProfileError });
});
