/* On-demand DOM reading of public Zeta lorebook cards. No private endpoints or storage. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./character-screen-reader.js"));
  else root.ZetaCharacterLorebookReader = factory(root.ZetaCharacterScreenReader);
})(typeof globalThis !== "undefined" ? globalThis : this, function (Reader) {
  "use strict";
  const { pageIdentity } = Reader;
  const MAX_CHARS = 50000, MAX_BOOKS = 5;
  const IGNORE = 'script,style,template,noscript,input,textarea,select,svg,nav,dialog,[hidden],[inert],[aria-hidden="true"],[data-zeta-probe-owned],[role="dialog"],[role="log"],[data-key^="message-"],[contenteditable]:not([contenteditable="false"])';
  const BLOCK = /^(?:DIV|P|H[1-6]|SECTION|ARTICLE|LI|UL|OL|DL|DT|DD|PRE|BLOCKQUOTE|TR|MAIN|BR)$/;
  const clean = value => String(value || "").replace(/\r\n?/g, "\n").trim();
  function hidden(node, doc) {
    if (node.matches(IGNORE) || (node.tagName === "DETAILS" && !node.hasAttribute("open"))) return true;
    const style = doc.defaultView?.getComputedStyle?.(node);
    return style?.display === "none" || ["hidden", "collapse"].includes(style?.visibility)
      || style?.contentVisibility === "hidden" || style?.opacity === "0";
  }
  function visible(node, doc) {
    if (!node?.getClientRects().length || node.isConnected === false) return false;
    for (let current = node; current; current = current.parentElement) if (hidden(current, doc)) return false;
    return true;
  }
  function contents(doc) {
    const roots = [...doc.querySelectorAll("#contents")].filter(node => visible(node, doc));
    return roots.length === 1 ? roots[0] : null;
  }
  function readDocument(doc, url, cardText = "") {
    const identity = pageIdentity(url);
    if (identity?.kind !== "lorebook") return null;
    const root = contents(doc);
    if (!root) return null;
    // The title and creator precede the two tabs. The release date separates the
    // last public entry from unrelated plots and their descriptions.
    let nodes = 0, header = "", body = "", phase = 0, invalid = false;
    function append(value) {
      if (phase === 0) header += value;
      if (phase === 2) body += value;
      if (header.length + body.length > 200000) throw new RangeError("설정집 화면이 너무 큽니다.");
    }
    function visit(node) {
      if (invalid) return;
      if (++nodes > 30000) throw new RangeError("설정집 화면의 요소가 너무 많습니다.");
      if (node.nodeType === 3) { append(node.nodeValue || ""); return; }
      if (node.nodeType !== 1 || hidden(node, doc)) return;
      const role = node.getAttribute("role");
      if (node.tagName === "BUTTON" || role === "button" || role === "tab") {
        const name = clean(node.innerText || node.textContent);
        if (name === "설정집 정보") {
          if (phase !== 0 || node.getAttribute("aria-selected") === "false") invalid = true;
          phase = 1;
        } else if (phase === 1 && name === "연결 플롯") {
          if (node.getAttribute("aria-selected") === "true") invalid = true;
          phase = 2;
        } else if (phase === 2 && node.getAttribute("aria-expanded") === "false") invalid = true;
        return;
      }
      if (phase === 2 && node.tagName === "A" && /\/plots\//.test(node.getAttribute("href") || "")) {
        // Ignore recommendation cards, but never accept a plot list as a body.
        if (!body.includes("출시일")) invalid = true;
        return;
      }
      const block = BLOCK.test(node.tagName) || role === "heading";
      if (block) append("\n");
      // The keyword chips are separate children of a flex row, sometimes
      // adjacent spans with no whitespace in their text nodes.
      const row = /(?:flex|grid)$/.test(doc.defaultView?.getComputedStyle?.(node).display || "");
      for (const child of node.childNodes) {
        if (row && child.nodeType === 1) append("\n");
        visit(child);
      }
      if (block) append("\n");
    }
    visit(root);
    if (invalid || phase !== 2) return null;
    const headings = header.split("\n").map(clean).filter(item => item && item !== "플롯 연결");
    const title = headings.find(line => !cardText || cardText.includes(line));
    if (!title || title.length > 200 || /^(대화량|연결 플롯|@)/.test(title)) return null;
    const footer = /(?:^|\n)[ \t]*출시일\s*\d{4}\s*[./-]\s*\d{1,2}\s*[./-]\s*\d{1,2}/g;
    const end = footer.exec(body);
    if (!end || footer.test(body)) return null;
    const text = body.slice(0, end.index).split("\n").map(clean).filter(Boolean).join("\n");
    if (!text || /^(?:일시적인 오류가 발생했어요|연결된 플롯이 없어요|등록된 설정이 없어요|비공개 설정집입니다)/.test(text)) return null;
    if (text.length > MAX_CHARS) throw new RangeError("설정집 본문이 50,000자를 초과했습니다.");
    return { url: identity.sourceUrl, title, text };
  }
  function findCard(doc, profileUrl, bookUrl) {
    const root = contents(doc);
    if (!root) return null;
    const cards = [...root.querySelectorAll("a[href]")].filter(node => {
      if (!visible(node, doc) || node.hasAttribute("download")
        || !["", "_self"].includes((node.getAttribute("target") || "").toLowerCase())) return false;
      try {
        const url = new URL(node.href || node.getAttribute("href"), profileUrl);
        return pageIdentity(url.href)?.sourceUrl === bookUrl;
      } catch { return false; }
    });
    return cards.length === 1 ? cards[0] : null;
  }
  // Pushing a new page can evict the oldest entry. The profile then moves one
  // slot left, so the new book's index can equal the profile's original index.
  // Never accept that case on the URL or index alone. A replace can look alike.
  function canReturn(navigation, original, before, opened) {
    if (!navigation) return !original;
    const current = navigation.currentEntry;
    if (!original || !current || !(original.index >= 0 && current.index > 0)) return false;
    if (!original.key || typeof navigation.entries !== "function") {
      return current.index === original.index + 1;
    }
    if (!current.key || current.key === original.key || current.url !== opened) return false;
    const previous = navigation.entries()[current.index - 1];
    return previous?.key === original.key && previous.url === before;
  }
  async function collect({ doc, win, sources, active, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
    const before = win.location.href, start = pageIdentity(before);
    const books = [], failures = [];
    const changed = reason => { throw new Error(`설정집을 읽는 동안 화면이 바뀌었습니다. ${reason} 작품 프로필에서 다시 불러와 주세요.`); };
    if (!start || start.sourceUrl !== sources[0]?.url || win !== win.top) changed("처음 연 페이지와 일치하지 않습니다.");
    const urls = start.kind === "profile" ? sources.slice(1).map(item => item.url) : [start.sourceUrl];
    if (urls.length > MAX_BOOKS || urls.some(url => {
      const book = pageIdentity(url);
      return book?.kind !== "lorebook" || book.origin !== start.origin || book.sourceUrl !== url;
    })) changed("연결된 설정집 목록을 확인할 수 없습니다.");
    let interrupted = false;
    const interrupt = event => { if (active() && event.isTrusted) interrupted = true; };
    const check = () => {
      if (!active()) throw new Error("확장 프로그램 연결이 종료되어 설정집 읽기를 중단했습니다.");
      if (interrupted) throw new Error("화면 조작이 감지되어 설정집 읽기를 중단했습니다. 작품 프로필에서 다시 불러와 주세요.");
    };
    const until = async (deadline, sample) => {
      do {
        check();
        const value = sample();
        if (value) return value;
        await pause(100);
      } while (now() < deadline);
      check();
      return null;
    };
    const deadline = now() + 21000;
    win.addEventListener("pointerdown", interrupt, true);
    win.addEventListener("keydown", interrupt, true);
    try {
      for (const [i, url] of urls.entries()) {
        const step = `${i + 1}번 설정집`;
        const historyError = () => {
          throw new Error(`${step}에서 원래 작품으로 돌아갈 방문 기록을 확인하지 못했습니다. 새 탭에서 작품 프로필을 열고 다시 불러와 주세요.`);
        };
        check();
        if (win.location.href !== before) changed(`${step}을 열기 전 주소가 달라졌습니다.`);
        const limit = Math.min(deadline, now() + 5000);
        let cardText = "", entered = false, original;
        if (now() >= limit) { failures.push(`${i + 1}번 시간 초과`); continue; }
        if (start.kind === "profile") {
          const card = await until(Math.min(limit, now() + 2000), () => {
            if (win.location.href !== before) changed(`${step} 카드를 찾는 중 주소가 달라졌습니다.`);
            return findCard(doc, before, url);
          });
          check();
          if (!card || !win.history?.back || !(cardText = clean(card.innerText))) {
            failures.push(`${i + 1}번 카드 미확인`); continue;
          }
          check();
          if (win.location.href !== before || card !== findCard(doc, before, url)) changed(`${step} 카드가 교체됐습니다.`);
          // Allow the SPA's own click handler but cancel any remaining browser
          // default. A full document navigation would destroy the handoff.
          const entry = win.navigation?.currentEntry;
          if (win.navigation && !(entry?.index >= 0)) historyError();
          if (entry) original = { index: entry.index, key: entry.key };
          const guard = event => { if (event.target === card) event.preventDefault(); };
          win.addEventListener("click", guard);
          try { card.click(); } finally { win.removeEventListener("click", guard); }
          entered = await until(limit, () => {
            if (win.location.href === before) return false;
            if (pageIdentity(win.location.href)?.sourceUrl !== url) changed(`${step} 링크와 다른 페이지가 열렸습니다.`);
            return true;
          });
          check();
          if (!entered) { failures.push(`${i + 1}번 이동 실패`); continue; }
          if (!canReturn(win.navigation, original, before, win.location.href)) historyError();
        }
        const opened = win.location.href;
        let previous, book, reason = "본문 미확인";
        try {
          book = await until(limit, () => {
            if (win.location.href !== opened) changed(`${step} 본문 주소가 달라졌습니다.`);
            const current = readDocument(doc, opened, cardText);
            if (current && current.title === previous?.title && current.text === previous.text) return current;
            previous = current; return null;
          });
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          reason = error.message;
        } finally {
          check();
          if (win.location.href !== opened) changed(`${step} 본문 주소가 달라졌습니다.`);
          if (entered) {
            // The SPA may have added a same-URL entry while rendering the body.
            if (!canReturn(win.navigation, original, before, opened)) historyError();
            win.history.back();
            const restored = await until(now() + 3000, () => {
              if (win.location.href === opened) return false;
              if (win.location.href !== before) changed(`${step}에서 다른 페이지로 돌아왔습니다.`);
              if (original?.key && win.navigation?.currentEntry?.key !== original.key) historyError();
              return findCard(doc, before, url);
            });
            check();
            if (!restored && win.location.href !== before) changed(`${step}에서 원래 화면으로 돌아오지 못했습니다.`);
          }
        }
        if (book) books.push(book);
        else failures.push(`${i + 1}번 ${reason}`);
      }
      check();
      if (win.location.href !== before) changed("처음 연 페이지로 돌아오지 못했습니다.");
      return { books, failures };
    } finally {
      win.removeEventListener("pointerdown", interrupt, true);
      win.removeEventListener("keydown", interrupt, true);
    }
  }
  return Object.freeze({ collect, readDocument });
});
