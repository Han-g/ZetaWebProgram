/* Reads one linked, rendered Zeta lorebook in a temporary tab. No AI, fetch or credential access. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaLorebookReaderService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const MAX_SOURCE_CHARS = 40000;
  const messages = Object.freeze({
    SENDER: "설정집 읽기 요청의 실행 위치를 확인하지 못해 중단했습니다.",
    SOURCE: "현재 화면은 캐릭터 공개 프로필이 아닙니다. 설정을 가져올 캐릭터의 공개 프로필을 열어 주세요. 채팅방과 대화 프로필 편집 화면에서는 설정집을 읽을 수 없습니다.",
    CONNECTION: "제타 화면과 확장의 연결을 확인하지 못했습니다. 제타 탭만 새로고침한 뒤 설정 정보 불러오기를 눌러 주세요.",
    LINK: "현재 프로필과 같은 제타 사이트의 설정집 링크만 읽을 수 있습니다.",
    BUSY: "이 탭에서 설정집을 읽고 있습니다. 완료된 뒤 다시 눌러 주세요.",
    UNAVAILABLE: "설정집 탭을 열거나 읽지 못했습니다. 확장을 새로고침한 뒤 다시 시도해 주세요.",
    REDIRECT: "설정집 페이지가 다른 주소로 이동하여 읽기를 중단했습니다.",
    CHANGED: "원래 프로필 화면이 바뀌어 설정집 결과를 적용하지 않았습니다.",
    RESPONSE: "설정집 화면의 읽기 결과를 확인하지 못했습니다.",
    LIMIT: "설정집 원문이 40,000자를 초과하여 읽기를 중단했습니다. 내용을 임의로 잘라내지 않습니다.",
    TIMEOUT: "설정집 내용이 제한 시간 안에 준비되지 않았습니다. 페이지를 직접 열어 확인한 뒤 다시 시도해 주세요."
  });
  class LorebookReadError extends Error {
    constructor(code) { super(messages[code]); this.name = "LorebookReadError"; this.code = code; }
  }
  const fail = code => { throw new LorebookReadError(code); };
  function safeError(error) {
    const code = error instanceof LorebookReadError && Object.hasOwn(messages, error.code) ? error.code : "UNAVAILABLE";
    return { code, message: messages[code] };
  }
  function zetaUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.port
        || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))) return null;
      return url;
    } catch { return null; }
  }
  function profileUrl(value) {
    const url = zetaUrl(value);
    if (!url || !/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?plots\/[a-zA-Z0-9_-]{1,128}\/profile\/?$/.test(url.pathname)) return null;
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  }
  function lorebookUrl(value) {
    const url = zetaUrl(value);
    if (!url || url.search || url.hash || !/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?lorebooks\/[a-zA-Z0-9_-]{1,128}\/?$/.test(url.pathname)) return null;
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  }
  function createService({ chromeApi = globalThis.chrome, timeoutMs = 10000, pollMs = 250 } = {}) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || !Number.isFinite(pollMs) || pollMs <= 0) {
      throw new TypeError("설정집 대기 시간은 양수여야 합니다.");
    }
    const activeSources = new Set();
    async function read(value) {
      const sender = value?.sender;
      const sourceId = sender?.tab?.id;
      const senderSite = zetaUrl(sender?.url);
      if (!chromeApi?.runtime?.id || sender?.id !== chromeApi.runtime.id
        || !Number.isSafeInteger(sourceId) || sourceId < 0 || (sender.frameId !== undefined && sender.frameId !== 0)
        || !senderSite || (sender.documentId !== undefined
          && (typeof sender.documentId !== "string" || !sender.documentId || sender.documentId.length > 128))) fail("SENDER");
      // A SPA can change its route without replacing the sender document. Validate its
      // origin here, then ask that document for the current route before classifying it.
      const sourceOptions = { frameId: 0, ...(sender.documentId ? { documentId: sender.documentId } : {}) };
      let sourceUrl = null;
      const target = lorebookUrl(value?.url);
      if (!target || new URL(target).origin !== senderSite.origin) fail("LINK");
      const tabs = chromeApi.tabs;
      if (!tabs || !["create", "get", "sendMessage", "remove"].every(name => typeof tabs[name] === "function")) fail("UNAVAILABLE");
      if (activeSources.has(sourceId)) fail("BUSY");
      activeSources.add(sourceId);
      let createdId = null, cancelled = false, deadlineTimer, result;
      const removedIds = new Set();
      const timeout = new Promise((_, reject) => {
        deadlineTimer = setTimeout(() => { cancelled = true; reject(new LorebookReadError("TIMEOUT")); }, timeoutMs);
      });
      const within = promise => Promise.race([Promise.resolve(promise), timeout]);
      async function removeOwned(id) {
        if (!Number.isSafeInteger(id) || id < 0 || id === sourceId || removedIds.has(id)) return true;
        removedIds.add(id);
        let cleanupTimer;
        try {
          // Cleanup must not leave the caller waiting indefinitely on a browser API failure.
          return await Promise.race([
            Promise.resolve(tabs.remove(id)).then(() => true, () => false),
            new Promise(resolve => { cleanupTimer = setTimeout(() => resolve(false), 500); })
          ]);
        } catch { return false; }
        finally { clearTimeout(cleanupTimer); }
      }
      async function pause() {
        let timer;
        try { await within(new Promise(resolve => { timer = setTimeout(resolve, pollMs); })); }
        finally { clearTimeout(timer); }
      }
      async function contextUrl(id) {
        try {
          const response = await within(tabs.sendMessage(id, { type: "ZETA_CHARACTER_SCREEN_CONTEXT" },
            id === sourceId ? sourceOptions : { frameId: 0 }));
          return response?.ok === true && typeof response.sourceUrl === "string" ? response.sourceUrl : null;
        } catch (error) {
          if (error instanceof LorebookReadError) throw error;
          return null;
        }
      }
      async function assertSource() {
        let tab;
        try { tab = await within(tabs.get(sourceId)); }
        catch (error) { if (error instanceof LorebookReadError) throw error; fail("CHANGED"); }
        if (!tab || (tab.pendingUrl && profileUrl(tab.pendingUrl) !== sourceUrl)) fail("CHANGED");
        if (tab.url && profileUrl(tab.url) !== sourceUrl) fail("CHANGED");
        // Always recheck the source document, even if tabs.Tab.url is available, so a
        // replacement document at the same URL cannot finish an older document's read.
        if (profileUrl(await contextUrl(sourceId)) !== sourceUrl) fail("CHANGED");
      }
      async function targetReady() {
        let tab;
        try { tab = await within(tabs.get(createdId)); }
        catch (error) { if (error instanceof LorebookReadError) throw error; fail("UNAVAILABLE"); }
        if (!tab) fail("UNAVAILABLE");
        if (tab.pendingUrl && lorebookUrl(tab.pendingUrl) !== target) fail("REDIRECT");
        let actual = tab.url;
        if (!actual || actual === "about:blank") {
          actual = await contextUrl(createdId);
          if (!actual) return false; // Script or navigation is not ready yet.
        }
        if (lorebookUrl(actual) !== target) fail("REDIRECT");
        return true;
      }
      try {
        const actual = await contextUrl(sourceId);
        if (!actual) fail("CONNECTION");
        sourceUrl = profileUrl(actual);
        if (!sourceUrl) fail("SOURCE");
        if (new URL(sourceUrl).origin !== senderSite.origin) fail("CHANGED");
        await assertSource();
        // A late tabs.create response is still ours to close even after the public read timed out.
        const creation = Promise.resolve(tabs.create({ url: target, active: false })).then(async tab => {
          if (!Number.isSafeInteger(tab?.id) || tab.id < 0 || tab.id === sourceId) fail("UNAVAILABLE");
          if (cancelled) { await removeOwned(tab.id); fail("TIMEOUT"); }
          createdId = tab.id;
          return tab;
        });
        await within(creation);
        let previous = null;
        while (!cancelled) {
          await assertSource();
          let response = null;
          if (await targetReady()) {
            try {
              response = await within(tabs.sendMessage(createdId,
                { type: "ZETA_CHARACTER_SCREEN_READ", kind: "lorebook" }, { frameId: 0 }));
            } catch (error) {
              if (error instanceof LorebookReadError) throw error;
              // The content script may not have loaded yet. Recheck the same created tab only.
            }
          }
          if (response?.ok === true) {
            if (response.kind !== "lorebook" || lorebookUrl(response.sourceUrl) !== target
              || typeof response.fields?.worldbook !== "string") fail("RESPONSE");
            const worldbook = response.fields.worldbook;
            if (worldbook.length > MAX_SOURCE_CHARS) fail("LIMIT");
            if (worldbook.trim() && worldbook === previous) {
              await assertSource();
              if (!(await targetReady())) fail("REDIRECT");
              result = { fields: { worldbook }, sourceUrl: target,
                warnings: Array.isArray(response.warnings) ? response.warnings.filter(item => typeof item === "string" && item.length <= 400).slice(0, 10) : [] };
              break;
            }
            previous = worldbook.trim() ? worldbook : null;
          } else previous = null;
          await pause();
        }
        if (!result) fail("TIMEOUT");
      } catch (error) {
        if (error instanceof LorebookReadError) throw error;
        fail("UNAVAILABLE");
      } finally {
        cancelled = true;
        clearTimeout(deadlineTimer);
        const closed = await removeOwned(createdId);
        if (!closed && result) result.warnings.push("읽기에 사용한 임시 설정집 탭을 자동으로 닫지 못했습니다. 직접 닫아 주세요.");
        activeSources.delete(sourceId);
      }
      return result;
    }
    return Object.freeze({ read });
  }
  return Object.freeze({ createService, safeError, LorebookReadError, MAX_SOURCE_CHARS });
});
