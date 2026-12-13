/* Text is evidence only for an exact, current Zeta lorebook link. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterLorebooks = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const MAX_BOOKS = 5, MAX_TITLE = 200, MAX_TEXT = 50000;
  function normalize(value, sources) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > MAX_BOOKS || !Array.isArray(sources)) {
      throw new TypeError("연결된 설정집을 최대 5개까지 확인할 수 있습니다.");
    }
    if (!value.length) return [];
    const links = new Map();
    for (const source of sources) {
      const link = new URL(source.url);
      if (!/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?lorebooks\/[\w-]{1,128}$/i.test(link.pathname)) continue;
      if (link.protocol !== "https:" || !(link.hostname === "zeta-ai.io" || link.hostname.endsWith(".zeta-ai.io"))
        || link.username || link.password || link.port || source.url !== link.origin + link.pathname
        || links.has(source.url) || links.size >= MAX_BOOKS) throw new TypeError("설정집 주소를 확인해 주세요.");
      links.set(source.url, null);
    }
    for (const book of value) {
      if (!book || typeof book !== "object" || Array.isArray(book) || Object.keys(book).length !== 3
        || !["title", "url", "text"].every(key => Object.hasOwn(book, key) && typeof book[key] === "string")
        || links.get(book.url) !== null || !book.title.trim() || !book.text.trim()
        || book.title.length > MAX_TITLE || book.text.length > MAX_TEXT) {
        throw new TypeError("현재 출처와 일치하는 설정집 제목·본문을 확인해 주세요. 본문은 권당 50,000자까지 보관합니다.");
      }
      links.set(book.url, { url: book.url, title: book.title, text: book.text });
    }
    return [...links.values()].filter(Boolean);
  }
  return Object.freeze({ normalize, MAX_BOOKS, MAX_TITLE, MAX_TEXT });
});
