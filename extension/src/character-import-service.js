/* One-time handoff of public character settings to a new extension page. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./character-lorebooks.js") : root.ZetaCharacterLorebooks);
  if (common) module.exports = api;
  else root.ZetaCharacterImportService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Lorebooks) {
  "use strict";
  const STORAGE_KEY = "zetaProbe.characterImport.v1";
  const TTL_MS = 10 * 60 * 1000;
  const MAX_ENTRIES = 5;
  const MAX_SOURCE_CHARS = 40000;
  const MAX_SOURCE_LINKS = 6; // One profile and up to five linked lorebooks.
  const MAX_IMAGE_URL_CHARS = 2048;
  const MAX_PROFILE_IMAGES = 40;
  const PROFILE_IMAGE_HOST = "image.zeta-ai.io";
  const PROFILE_IMAGE_PATH = /^\/(?:profile-image|plot-cover-image)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,3}\.(?:png|jpe?g|webp)$/i;
  const TYPES = Object.freeze(["ZETA_CHARACTER_IMPORT_ACTIVE", "ZETA_CHARACTER_CONTEXT_OPEN", "ZETA_CHARACTER_CONTEXT_TAKE"]);
  const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const messages = Object.freeze({
    SENDER: "설정을 가져오는 요청의 출처를 확인하지 못했습니다. 제타 공개 프로필의 캐릭터 설정 패널이나 확장 팝업에서 실행해 주세요.",
    SOURCE: "현재 탭은 설정을 읽을 수 있는 제타 공개 프로필·설정집·채팅방 화면이 아닙니다. 해당 화면에서 ‘설정 불러오기’를 눌러 주세요.",
    CONNECTION: "현재 탭의 확장 연결에 응답이 없습니다. 확장을 설치·업데이트한 직후라면 제타 탭을 한 번 새로고침해 연결해 주세요. 이후 제타 안에서 화면을 이동할 때는 새로고침할 필요가 없습니다.",
    CHANGED: "읽는 동안 원래 페이지가 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.",
    DATA: "읽은 설정 정보의 형식이나 출처를 확인하지 못했습니다. 원래 프로필에서 다시 불러와 주세요.",
    LIMIT: "소개·캐릭터 설정·에피소드·추천 대화 프로필과 참고 링크의 합계가 40,000자를 초과했습니다. 내용을 잘라내지 않았습니다.",
    STORAGE: "설정 전달용 세션 저장소를 사용할 수 없습니다. Chrome을 확인하고 다시 시도해 주세요.",
    OPEN: "캐릭터 작업 화면을 열지 못했습니다. 다시 불러와 주세요.",
    EXPIRED: "전달할 설정이 만료되었거나 이미 불러왔습니다. 제타 프로필에서 다시 불러와 주세요.",
    BUSY: "이 프로필의 설정을 불러오는 중입니다. 잠시 기다려 주세요.",
    COLLECT: "설정을 불러오지 못했습니다. 제타 화면의 ‘캐릭터 설정’에서 ‘설정 불러오기’를 누르면 자세한 이유를 확인할 수 있습니다. 추천 대화 프로필은 선택 사항입니다."
  });
  class CharacterImportError extends Error {
    constructor(code) { super(messages[code]); this.name = "CharacterImportError"; this.code = code; }
  }
  const fail = code => { throw new CharacterImportError(code); };
  function safeError(error) {
    const code = error instanceof CharacterImportError && Object.hasOwn(messages, error.code) ? error.code : "COLLECT";
    return { code, message: messages[code] };
  }
  const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length
    && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
  function zetaUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.port
        || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))) return null;
      return url;
    } catch { return null; }
  }
  function sourceIdentity(value) {
    const url = zetaUrl(value);
    if (!url || !/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?(?:plots\/[A-Za-z0-9_-]{1,128}\/profile|lorebooks\/[A-Za-z0-9_-]{1,128})\/?$/.test(url.pathname)) return null;
    return { identity: url.href, origin: url.origin, sourceUrl: `${url.origin}${url.pathname.replace(/\/$/, "")}` };
  }
  function roomIdentity(value) {
    const url = zetaUrl(value);
    if (!url || !/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?rooms\/[A-Za-z0-9_-]{1,128}\/?$/.test(url.pathname)) return null;
    return { identity: url.href, origin: url.origin, sourceUrl: `${url.origin}${url.pathname.replace(/\/$/, "")}`, room: true };
  }
  function ownPage(sender, extensionId, page) {
    if (!extensionId || sender?.id !== extensionId || (sender.frameId !== undefined && sender.frameId !== 0)) return null;
    try {
      const url = new URL(sender.url);
      return url.protocol === "chrome-extension:" && url.hostname === extensionId && url.pathname === `/${page}`
        && !url.search && !url.username && !url.password && !url.port ? url : null;
    } catch { return null; }
  }
  function normalizeContext(value, expectedSource) {
    const hasImage = plain(value) && Object.hasOwn(value, "profileImage");
    const hasImages = plain(value) && Object.hasOwn(value, "profileImages");
    const hasBooks = plain(value) && Object.hasOwn(value, "lorebooks");
    if (!exact(value, ["fields", "sources", "warnings", ...(hasBooks ? ["lorebooks"] : []),
      ...(hasImage ? ["profileImage"] : []), ...(hasImages ? ["profileImages"] : [])])
      || !exact(value.fields, ["concept", "worldbook", "character", ...(plain(value.fields) && Object.hasOwn(value.fields, "episode") ? ["episode"] : []),
        ...(plain(value.fields) && Object.hasOwn(value.fields, "recommendedProfile") ? ["recommendedProfile"] : [])])) fail("DATA");
    const fields = {};
    for (const key of ["concept", "worldbook", "character", "episode", ...(Object.hasOwn(value.fields, "recommendedProfile") ? ["recommendedProfile"] : [])]) {
      const text = key === "episode" && !Object.hasOwn(value.fields, key) ? "" : value.fields[key];
      if (typeof text !== "string") fail("DATA");
      fields[key] = text;
    }
    if (Object.values(fields).reduce((sum, text) => sum + text.length, 0) > MAX_SOURCE_CHARS) fail("LIMIT");
    if (!Object.values(fields).some(text => text.trim())) fail("DATA");
    if (!Array.isArray(value.sources) || !value.sources.length || value.sources.length > MAX_SOURCE_LINKS) fail("DATA");
    let origin;
    const sources = value.sources.map((source, index) => {
      if (!exact(source, ["label", "url"]) || typeof source.label !== "string" || !source.label.trim() || source.label.length > 100) fail("DATA");
      const identity = sourceIdentity(source.url);
      if (!identity || (index === 0 && expectedSource && identity.sourceUrl !== expectedSource)) fail("DATA");
      if (index === 0) origin = identity.origin;
      else if (origin !== identity.origin) fail("DATA");
      return { label: source.label, url: identity.sourceUrl };
    });
    // Bodies have their own per-book limits and must match this handoff's links.
    // Validate on both sides of the session store, including after a worker restart.
    let lorebooks;
    if (hasBooks) {
      if (!Array.isArray(value.lorebooks)) fail("DATA");
      try { lorebooks = Lorebooks.normalize(value.lorebooks, sources); } catch { fail("DATA"); }
    }
    if (!Array.isArray(value.warnings) || value.warnings.length > 10
      || value.warnings.some(text => typeof text !== "string" || text.length > 400)) fail("DATA");
    function normalizeImage(supplied) {
      if (!exact(supplied, ["url", "sourceUrl", "label"])
        || typeof supplied.url !== "string" || supplied.url.length > MAX_IMAGE_URL_CHARS
        || typeof supplied.sourceUrl !== "string" || supplied.sourceUrl.length > MAX_IMAGE_URL_CHARS
        || typeof supplied.label !== "string" || !supplied.label.trim() || supplied.label.length > 100
        || /[\u0000-\u0020\\]/.test(supplied.url)) fail("DATA");
      const source = sourceIdentity(supplied.sourceUrl);
      if (!source || !/\/plots\/[^/]+\/profile$/.test(source.sourceUrl) || source.sourceUrl !== sources[0].url) fail("DATA");
      let imageUrl;
      try { imageUrl = new URL(supplied.url); } catch { fail("DATA"); }
      const rawPath = /^https:\/\/[^/?#]+([^?#]*)/i.exec(supplied.url)?.[1];
      if (imageUrl.protocol !== "https:" || imageUrl.username || imageUrl.password || imageUrl.port
        || imageUrl.hostname !== PROFILE_IMAGE_HOST || imageUrl.hash || !rawPath || rawPath !== imageUrl.pathname
        || !PROFILE_IMAGE_PATH.test(rawPath) || rawPath.split("/").some(part => part === "." || part === "..")) fail("DATA");
      return { url: imageUrl.href, sourceUrl: source.sourceUrl, label: supplied.label.trim() };
    }
    const profileImage = hasImage ? normalizeImage(value.profileImage) : undefined;
    let profileImages;
    if (hasImages) {
      if (!Array.isArray(value.profileImages) || value.profileImages.length > MAX_PROFILE_IMAGES) fail("DATA");
      profileImages = value.profileImages.map(normalizeImage);
      if (profileImage && !profileImages.some(image => image.url === profileImage.url
        && image.sourceUrl === profileImage.sourceUrl && image.label === profileImage.label)) fail("DATA");
    }
    return { fields, sources, warnings: [...value.warnings], ...(hasBooks ? { lorebooks } : {}),
      ...(hasImage ? { profileImage } : {}), ...(hasImages ? { profileImages } : {}) };
  }
  function createService({ chromeApi = globalThis.chrome, now = Date.now,
    randomUUID = () => globalThis.crypto.randomUUID(), collectTimeoutMs = 80000, contextTimeoutMs = 3000 } = {}) {
    const extensionId = chromeApi?.runtime?.id;
    let tail = Promise.resolve();
    const busySources = new Set();
    const enqueue = operation => {
      const pending = tail.then(operation); tail = pending.catch(() => {}); return pending;
    };
    function session() {
      const area = chromeApi?.storage?.session;
      if (!area || typeof area.get !== "function" || typeof area.set !== "function") fail("STORAGE");
      return area;
    }
    async function entriesAt(time) {
      let stored;
      try { stored = (await session().get(STORAGE_KEY))[STORAGE_KEY]; }
      catch { fail("STORAGE"); }
      if (stored === undefined) return {};
      if (!exact(stored, ["schemaVersion", "entries"]) || stored.schemaVersion !== 1 || !plain(stored.entries)
        || Object.keys(stored.entries).length > MAX_ENTRIES) fail("STORAGE");
      const entries = {};
      for (const [token, value] of Object.entries(stored.entries)) {
        if (!TOKEN.test(token) || !exact(value, ["createdAt", "context"]) || !Number.isSafeInteger(value.createdAt)) fail("STORAGE");
        if (time < value.createdAt || time - value.createdAt >= TTL_MS) continue;
        try { entries[token] = { createdAt: value.createdAt, context: normalizeContext(value.context) }; }
        catch { fail("STORAGE"); }
      }
      return entries;
    }
    async function write(entries) {
      try { await session().set({ [STORAGE_KEY]: { schemaVersion: 1, entries } }); }
      catch { fail("STORAGE"); }
    }
    async function remove(token) {
      return enqueue(async () => { const entries = await entriesAt(now()); delete entries[token]; await write(entries); });
    }
    async function openContext(context) {
      let token;
      try { token = randomUUID(); } catch { fail("OPEN"); }
      if (typeof token !== "string" || !TOKEN.test(token)) fail("OPEN");
      await enqueue(async () => {
        const time = now(), entries = await entriesAt(time);
        if (entries[token]) fail("OPEN");
        const oldest = Object.keys(entries).sort((a, b) => entries[a].createdAt - entries[b].createdAt);
        while (oldest.length >= MAX_ENTRIES) delete entries[oldest.shift()];
        entries[token] = { createdAt: time, context };
        await write(entries);
      });
      try {
        const url = new URL(chromeApi.runtime.getURL("options.html"));
        if (url.protocol !== "chrome-extension:" || url.hostname !== extensionId || url.pathname !== "/options.html"
          || url.search || url.hash) fail("OPEN");
        url.hash = `character-context=${token}`;
        const tab = await chromeApi.tabs.create({ url: url.href, active: true });
        if (!Number.isSafeInteger(tab?.id) || tab.id < 0) fail("OPEN");
      } catch {
        try { await remove(token); } catch { /* An inaccessible own entry expires after ten minutes. */ }
        fail("OPEN");
      }
      return { opened: true };
    }
    async function pageContext(tabId, documentId, allowRoom = false) {
      let reply, timer;
      try {
        reply = await Promise.race([
          chromeApi.tabs.sendMessage(tabId, { type: "ZETA_CHARACTER_SCREEN_CONTEXT" },
            { frameId: 0, ...(documentId ? { documentId } : {}) }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new CharacterImportError("CONNECTION")), contextTimeoutMs); })
        ]);
      } catch { fail("CONNECTION"); }
      finally { clearTimeout(timer); }
      if (reply?.ok !== true || typeof reply.sourceUrl !== "string") fail("CONNECTION");
      const identity = sourceIdentity(reply.sourceUrl) || (allowRoom ? roomIdentity(reply.sourceUrl) : null);
      if (!identity) fail("SOURCE");
      return identity;
    }
    async function withSource(tabId, operation) {
      if (busySources.has(tabId)) fail("BUSY");
      busySources.add(tabId);
      try { return await operation(); } finally { busySources.delete(tabId); }
    }
    async function handle(message, sender) {
      if (message?.type === "ZETA_CHARACTER_IMPORT_ACTIVE") {
        const page = ownPage(sender, extensionId, "popup.html");
        if (!page || page.hash) fail("SENDER");
        let tabs;
        try { tabs = await chromeApi.tabs.query({ active: true, currentWindow: true }); } catch { fail("SOURCE"); }
        if (tabs?.length !== 1 || !Number.isSafeInteger(tabs[0]?.id) || tabs[0].id < 0) fail("SOURCE");
        const tabId = tabs[0].id;
        return withSource(tabId, async () => {
          const before = await pageContext(tabId, undefined, true);
          let reply, timer;
          try {
            reply = await Promise.race([
              chromeApi.tabs.sendMessage(tabId, { type: "ZETA_CHARACTER_COLLECT" }, { frameId: 0 }),
              new Promise((_, reject) => { timer = setTimeout(() => reject(new CharacterImportError("COLLECT")), collectTimeoutMs); })
            ]);
          } catch { fail("COLLECT"); }
          finally { clearTimeout(timer); }
          if (reply?.ok !== true) fail("COLLECT");
          const after = await pageContext(tabId);
          // Collection may visit the room's profile list and return with ?fromRoom=true.
          // Bind the same tab/origin and public source; a room can only hand off its
          // resulting public plot, never a room URL or a detached supplied context.
          if (after.origin !== before.origin || (!before.room && after.sourceUrl !== before.sourceUrl)
            || (before.room && !/\/plots\/[^/]+\/profile$/.test(after.sourceUrl))) fail("CHANGED");
          const context = normalizeContext({ fields: reply.fields, sources: reply.sources, warnings: reply.warnings,
            ...(Object.hasOwn(reply, "lorebooks") ? { lorebooks: reply.lorebooks } : {}),
            ...(Object.hasOwn(reply, "profileImage") ? { profileImage: reply.profileImage } : {}),
            ...(Object.hasOwn(reply, "profileImages") ? { profileImages: reply.profileImages } : {}) }, after.sourceUrl);
          return openContext(context);
        });
      }
      if (message?.type === "ZETA_CHARACTER_CONTEXT_OPEN") {
        const senderSite = zetaUrl(sender?.url), tabId = sender?.tab?.id;
        if (!extensionId || sender?.id !== extensionId || !senderSite || !Number.isSafeInteger(tabId) || tabId < 0
          || (sender.frameId !== undefined && sender.frameId !== 0)) fail("SENDER");
        const documentId = typeof sender.documentId === "string" && sender.documentId ? sender.documentId : undefined;
        return withSource(tabId, async () => {
          // sender.url can describe the document's original route after an SPA navigation.
          // Validate the sender's site, then ask that top-frame document for its current URL.
          const before = await pageContext(tabId, documentId);
          if (before.origin !== senderSite.origin) fail("CHANGED");
          const context = normalizeContext(message.context, before.sourceUrl);
          const after = await pageContext(tabId, documentId);
          if (after.identity !== before.identity) fail("CHANGED");
          return openContext(context);
        });
      }
      if (message?.type === "ZETA_CHARACTER_CONTEXT_TAKE") {
        const page = ownPage(sender, extensionId, "options.html"), token = message.token;
        if (!page || !Number.isSafeInteger(sender?.tab?.id) || sender.tab.id < 0
          || typeof token !== "string" || !TOKEN.test(token) || page.hash !== `#character-context=${token}`) fail("SENDER");
        return enqueue(async () => {
          const entries = await entriesAt(now()), entry = entries[token];
          delete entries[token];
          await write(entries);
          if (!entry) fail("EXPIRED");
          return { context: { ...entry.context, createdAt: entry.createdAt } };
        });
      }
      fail("SENDER");
    }
    return Object.freeze({ handle });
  }
  return Object.freeze({ createService, safeError, CharacterImportError, TYPES, STORAGE_KEY, TTL_MS, MAX_ENTRIES, MAX_SOURCE_CHARS });
});
