/* Rendered profile text and cover metadata; lorebooks are collected as links only. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterScreenReader = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_SOURCE_CHARS = 40000;
  const MAX_LINKED_LOREBOOKS = 5;
  const MAX_PROFILE_IMAGES = 40;
  const PROFILE_IMAGE_HOST = "image.zeta-ai.io";
  const PROFILE_IMAGE_PATH = /^\/(?:profile-image|plot-cover-image)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,3}\.(?:png|jpe?g|webp)$/i;
  const MAX_WALK_NODES = 30000;
  const MAX_SCAN_CHARS = 200000;
  const BLOCKS = new Set(["DIV", "P", "SECTION", "ARTICLE", "LI", "UL", "OL", "DL", "DT", "DD", "PRE", "BLOCKQUOTE", "TR", "MAIN"]);
  const OMIT = 'script, style, template, noscript, input, textarea, select, svg, [data-zeta-probe-owned], [role="log"], [data-key^="message-"], [contenteditable]:not([contenteditable="false"])';
  const INTRO = ["소개", "기본 컨셉", "기본 콘셉트"];
  const CHARACTER = ["캐릭터", "캐릭터 설정"];
  const EPISODE = ["에피소드", "에피소드 소개", "시작 에피소드"];
  const END = ["댓글", "크리에이터 코멘트", "추천 플롯", "추천 이야기"];
  const BOUNDARIES = [...INTRO, ...CHARACTER, "설정집", ...EPISODE, ...END];
  const emptyFields = () => ({ concept: "", worldbook: "", character: "", episode: "", recommendedProfile: "" });
  const clean = value => String(value || "").replace(/\r\n?/g, "\n").trim();

  function pageIdentity(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.port || url.username || url.password
        || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))) return null;
      const profile = /^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?plots\/([A-Za-z0-9_-]{1,128})\/profile\/?$/.exec(url.pathname);
      const lorebook = /^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?lorebooks\/([A-Za-z0-9_-]{1,128})\/?$/.exec(url.pathname);
      if (!profile && !lorebook) return null;
      url.search = ""; url.hash = ""; url.pathname = url.pathname.replace(/\/$/, "");
      return { kind: profile ? "profile" : "lorebook", id: (profile || lorebook)[1], sourceUrl: url.href, origin: url.origin };
    } catch { return null; }
  }

  function failure(kind, sourceUrl, message) {
    return { kind, fields: emptyFields(), lorebookUrls: [], sourceUrl, warnings: [message] };
  }

  function lorebookLink(identity) {
    return { kind: "lorebook", fields: emptyFields(), lorebookUrls: [identity.sourceUrl], sourceUrl: identity.sourceUrl,
      warnings: ["설정집 링크만 수집했습니다. 본문은 읽지 않았습니다."] };
  }

  function parseVisibleSections(tokens, value) {
    const identity = pageIdentity(value);
    if (!identity) return failure("unsupported", "", "캐릭터의 공개 프로필이나 설정집 화면에서 실행해 주세요. 대화 본문은 설정으로 사용하지 않습니다.");
    if (!Array.isArray(tokens)) throw new TypeError("설정 화면의 읽기 결과가 올바르지 않습니다.");
    // A lorebook page supplies its canonical URL, not its text or access status.
    // Do this before scanning tokens so even very large books cannot hit a text limit.
    if (identity.kind === "lorebook") return lorebookLink(identity);
    const lines = tokens.map(token => ({ text: clean(token?.text), kind: token?.kind || "text", href: token?.href || "",
      selected: token?.selected === true })).filter(token => token.text);
    if (lines.reduce((size, token) => size + token.text.length, 0) > MAX_SCAN_CHARS) {
      throw new RangeError("설정 화면이 너무 커서 읽기를 중단했습니다. 필요한 설정을 따로 확인해 주세요. 내용을 잘라내지 않습니다.");
    }
    const result = { kind: identity.kind, fields: emptyFields(), lorebookUrls: [], sourceUrl: identity.sourceUrl, warnings: [] };
    const matching = (labels, after = -1) => {
      const all = lines.map((token, index) => ({ ...token, index }))
        .filter(token => token.index > after && labels.includes(token.text) && !["control", "link"].includes(token.kind));
      const headings = all.filter(token => token.kind === "heading");
      return headings.length ? headings : all;
    };
    const unique = (labels, label, after = -1, optional = false) => {
      const matches = matching(labels, after);
      if (matches.length > 1) { result.warnings.push(`${label} 구역이 여러 개여서 내용을 합치지 않았습니다.`); return -1; }
      if (!matches.length) { if (!optional) result.warnings.push(`${label} 구역을 화면에서 확인하지 못했습니다.`); return -1; }
      return matches[0].index;
    };
    const followingBoundary = index => {
      const semantic = lines.findIndex((token, i) => i > index && token.kind === "heading" && BOUNDARIES.includes(token.text));
      if (semantic >= 0) return semantic;
      return lines.findIndex((token, i) => i > index && !["link", "control"].includes(token.kind) && BOUNDARIES.includes(token.text));
    };
    const sectionText = (start, end) => lines.slice(start + 1, end)
      .filter(token => token.kind !== "control").map(token => token.text).join("\n").trim();

    if (identity.kind === "profile") {
      const intro = unique(INTRO, "소개·기본 컨셉", -1, true);
      const character = unique(CHARACTER, "캐릭터 설정", intro, true);
      for (const [field, start, label] of [["concept", intro, "소개"], ["character", character, "캐릭터"]]) {
        if (start < 0) continue;
        const end = followingBoundary(start);
        if (end < 0) result.warnings.push(`${label} 구역의 끝을 확인하지 못해 읽기를 보류했습니다.`);
        else result.fields[field] = sectionText(start, end);
      }
      const book = unique(["설정집"], "설정집", Math.max(intro, character), true);
      if (book >= 0) {
        const end = followingBoundary(book);
        if (end < 0) result.warnings.push("설정집 링크 구역의 끝을 확인하지 못했습니다.");
        else {
          for (const token of lines.slice(book + 1, end)) {
            if (token.kind !== "link" || !token.href) continue;
            let url;
            try { url = new URL(token.href, identity.sourceUrl); } catch { continue; }
            const linked = pageIdentity(url.href);
            if (linked?.kind === "lorebook" && linked.origin === identity.origin && !result.lorebookUrls.includes(linked.sourceUrl)) {
              result.lorebookUrls.push(linked.sourceUrl);
            }
          }
          if (result.lorebookUrls.length > MAX_LINKED_LOREBOOKS) result.warnings.push(`연결된 설정집이 ${MAX_LINKED_LOREBOOKS}개를 초과했습니다. 내용을 임의로 제외하지 않고 읽기를 보류합니다.`);
        }
      }
      const episode = unique(EPISODE, "에피소드");
      if (episode >= 0) {
        const end = followingBoundary(episode);
        const contents = lines.slice(episode + 1, end < 0 ? lines.length : end);
        // Explicit card/panel tokens keep alternatives separate. Heading-based
        // episodes are also split; never combine different starting scenarios.
        let entries = contents.filter(token => token.kind === "episode");
        if (!entries.length) {
          const titles = contents.map((token, index) => ({ ...token, index })).filter(token => token.kind === "heading");
          if (titles.length) entries = titles.map((title, index) => ({ selected: title.selected,
            text: contents.slice(title.index, titles[index + 1]?.index ?? contents.length)
              .filter(token => !["control", "link"].includes(token.kind)).map(token => token.text).join("\n").trim() }));
          else entries = [{ selected: false, text: contents.filter(token => !["control", "link"].includes(token.kind))
            .map(token => token.text).join("\n").trim() }];
        }
        entries = entries.filter(entry => entry.text);
        const selected = entries.filter(entry => entry.selected);
        const chosen = selected.length === 1 ? selected[0] : selected.length === 0 && entries.length === 1 ? entries[0] : null;
        if (chosen) result.fields.episode = chosen.text;
        else result.warnings.push(entries.length > 1
          ? "에피소드가 여러 개입니다. 사용할 에피소드 하나를 선택하거나 펼친 뒤 다시 불러와 주세요. 서로 다른 에피소드는 합치지 않았습니다."
          : "에피소드 본문을 읽지 못했습니다. 사용할 에피소드를 펼친 뒤 다시 불러오거나 에피소드 칸에 직접 붙여 넣어 주세요.");
      }
    }
    if (Object.values(result.fields).reduce((count, text) => count + text.length, 0) > MAX_SOURCE_CHARS) {
      throw new RangeError("프로필 소개·캐릭터 설정·에피소드의 합계가 40,000자를 초과했습니다. 내용을 잘라내거나 자동 요약하지 않았습니다.");
    }
    return result;
  }

  function readDocument(doc, value) {
    const identity = pageIdentity(value);
    if (!identity) return parseVisibleSections([], value);
    // No DOM traversal, hidden tab, fetch, or body length check for a lorebook link.
    if (identity.kind === "lorebook") return lorebookLink(identity);
    if (!doc?.querySelectorAll) throw new TypeError("설정 화면 문서를 읽을 수 없습니다.");
    const excludedCache = new WeakMap();
    function excluded(node) {
      if (!node || node.nodeType !== 1) return false;
      if (excludedCache.has(node)) return excludedCache.get(node);
      const style = doc.defaultView?.getComputedStyle?.(node);
      const closedDetails = node.tagName === "DETAILS" && !node.hasAttribute("open");
      const skip = node.matches?.(OMIT) || node.hasAttribute?.("hidden") || node.getAttribute?.("aria-hidden") === "true"
        || node.hasAttribute?.("inert") || style?.display === "none" || ["hidden", "collapse"].includes(style?.visibility)
        || style?.contentVisibility === "hidden" || style?.opacity === "0" || closedDetails || excluded(node.parentElement);
      excludedCache.set(node, !!skip); return !!skip;
    }
    const roots = [...doc.querySelectorAll("#contents")].filter(node => !excluded(node) && node.getClientRects().length > 0);
    if (roots.length !== 1) return failure(identity.kind, identity.sourceUrl, "설정 본문 영역을 하나로 확인하지 못했습니다. 공개 프로필·설정집을 연 뒤 다시 실행해 주세요.");
    const root = roots[0], tokens = [], profileImages = new Map(), imageNumbers = new Map();
    let pending = "", nodes = 0, scanned = 0, stop = false, foundProfileSection = false;
    let imageSection = "cover", imageOverflow = false, skippedImage = false;
    function updateImageSection(text) {
      if (INTRO.includes(text)) imageSection = "intro";
      else if (CHARACTER.includes(text)) imageSection = "character";
      else if (["설정집", ...EPISODE, ...END].includes(text)) imageSection = "other";
    }
    function collectProfileImage(node) {
      // Only the real cover before the introduction and named character images in
      // the character section are candidates; never avatars, blur layers or dialogs.
      if (identity.kind !== "profile" || node.tagName !== "IMG" || !node.getClientRects?.().length) return;
      const alt = clean(node.getAttribute?.("alt"));
      const cover = imageSection === "cover" && alt.toLowerCase() === "cover image";
      const named = imageSection === "character" ? /^Profile image of\s+(.+)$/i.exec(alt) : null;
      if (!cover && !named) return;
      const source = node.currentSrc || node.getAttribute?.("src") || "";
      if (typeof source !== "string" || !source || source.length > 2048 || /[\u0000-\u0020\\]/.test(source)) { skippedImage = true; return; }
      try {
        const url = new URL(source, identity.sourceUrl);
        if (url.protocol !== "https:" || url.username || url.password || url.port || url.href.length > 2048
          || url.hostname !== PROFILE_IMAGE_HOST || !PROFILE_IMAGE_PATH.test(url.pathname)) { skippedImage = true; return; }
        url.hash = "";
        const key = `${url.origin}${url.pathname}`;
        if (profileImages.has(key)) return; // The same photo may have several responsive sizes.
        if (profileImages.size >= MAX_PROFILE_IMAGES) { imageOverflow = true; return; }
        const name = named ? clean(named[1]).slice(0, 75) : "";
        const number = (imageNumbers.get(name) || 0) + 1;
        imageNumbers.set(name, number);
        profileImages.set(key, { url: url.href, sourceUrl: identity.sourceUrl,
          label: cover ? `캐릭터 프로필 이미지 ${number}` : `${name} · 프로필 이미지 ${number}`, cover });
      } catch { skippedImage = true; /* An unusable image must not discard readable settings. */ }
    }
    function append(text) {
      scanned += text.length;
      if (scanned > MAX_SCAN_CHARS) throw new RangeError("설정 화면이 너무 커서 읽기를 중단했습니다. 내용을 잘라내지 않습니다.");
      pending += text;
    }
    function flush() {
      for (const line of pending.split("\n")) if (clean(line)) {
        const text = clean(line);
        tokens.push({ kind: "text", text });
        updateImageSection(text);
      }
      pending = "";
    }
    function subtreeText(element) {
      let text = "";
      function visit(node) {
        if (++nodes > MAX_WALK_NODES) throw new RangeError("설정 화면의 요소가 너무 많아 읽기를 중단했습니다.");
        if (node.nodeType === 3) { text += node.nodeValue || ""; return; }
        if (node.nodeType !== 1 || excluded(node)) return;
        collectProfileImage(node);
        const block = BLOCKS.has(node.tagName) || /^H[1-6]$/.test(node.tagName);
        if (block || node.tagName === "BR") text += "\n";
        for (const child of node.childNodes || []) visit(child);
        if (block) text += "\n";
      }
      visit(element);
      scanned += text.length;
      if (scanned > MAX_SCAN_CHARS) throw new RangeError("설정 화면이 너무 커서 읽기를 중단했습니다. 내용을 잘라내지 않습니다.");
      return text.split("\n").map(line => line.trim()).filter(Boolean).join("\n");
    }
    function nestedEndHeading(element) {
      // The observed comments heading lives inside its navigation anchor. Do
      // not flatten that heading into a link and then collect the comment cards.
      for (const child of element.childNodes || []) {
        if (++nodes > MAX_WALK_NODES) throw new RangeError("설정 화면의 요소가 너무 많아 읽기를 중단했습니다.");
        if (child.nodeType !== 1 || excluded(child)) continue;
        if (/^H[1-6]$/.test(child.tagName) || child.getAttribute?.("role") === "heading") {
          const text = subtreeText(child);
          if (END.includes(text)) return text;
        }
        const nested = nestedEndHeading(child);
        if (nested) return nested;
      }
      return "";
    }
    function walk(node) {
      if (stop) return;
      if (++nodes > MAX_WALK_NODES) throw new RangeError("설정 화면의 요소가 너무 많아 읽기를 중단했습니다.");
      if (node.nodeType === 3) { append(node.nodeValue || ""); return; }
      if (node.nodeType !== 1 || excluded(node)) return;
      collectProfileImage(node);
      const role = node.getAttribute?.("role");
      const kind = /^H[1-6]$/.test(node.tagName) || role === "heading" ? "heading"
        : node.tagName === "BUTTON" || role === "button" || role === "tab" ? "control"
        : node.tagName === "A" ? "link" : null;
      if (kind) {
        flush();
        if (identity.kind === "profile" && ["link", "control"].includes(kind)) {
          const end = nestedEndHeading(node);
          if (end) {
            tokens.push({ kind: "heading", text: end }); updateImageSection(end);
            if (foundProfileSection) stop = true;
            return;
          }
        }
        const text = subtreeText(node);
        if (text) tokens.push({ kind, text, selected: node.getAttribute?.("aria-selected") === "true",
          ...(kind === "link" ? { href: node.getAttribute("href") || "" } : {}) });
        if (identity.kind === "profile" && kind === "heading") {
          updateImageSection(text);
          if (INTRO.includes(text) || CHARACTER.includes(text) || EPISODE.includes(text)) foundProfileSection = true;
          if (foundProfileSection && END.includes(text)) stop = true;
        }
        return;
      }
      const block = BLOCKS.has(node.tagName);
      if (block || node.tagName === "BR") flush();
      for (const child of node.childNodes || []) walk(child);
      if (block) flush();
    }
    walk(root); flush();
    const result = parseVisibleSections(tokens, identity.sourceUrl);
    if (identity.kind === "profile") {
      if (profileImages.size) {
        result.profileImages = [...profileImages.values()].sort((a, b) => Number(b.cover) - Number(a.cover))
          .map(({ cover, ...image }) => image);
        result.profileImage = { ...result.profileImages[0] };
        if (imageOverflow) result.warnings.push("프로필 이미지가 40개를 초과해 처음 40개 후보만 불러왔습니다. 필요한 이미지를 확인해 주세요.");
      } else {
        result.warnings.push("공개 프로필의 대표·캐릭터 이미지를 확인하지 못했습니다. 설정 정보만 불러옵니다.");
      }
      if (skippedImage) result.warnings.push("지원하는 제타 이미지 주소가 아닌 일부 후보를 제외했습니다. 설정 정보와 확인된 이미지 후보는 유지합니다.");
    }
    return result;
  }

  // Only the initial recommended-profile chooser is supported here. Personal
  // saved profiles and profile editors use different screens and are not sources.
  const PROFILE_CHOOSER_TITLE = "프로필을 선택하세요";
  const HEADINGS = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  function recommendedVisible(node, doc) {
    if (!node || node.isConnected === false || !node.getClientRects?.().length) return false;
    for (let current = node; current; current = current.parentElement) {
      // A fixed/absolute chooser can sit under a zero-height root or the chat
      // log shell. Neither makes its own rendered cards hidden. Message rows,
      // editable values and unrelated modal/form contents remain excluded.
      if (["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "INPUT", "TEXTAREA", "SELECT", "SVG"].includes(current.tagName)
        || String(current.getAttribute?.("data-key") || "").startsWith("message-")
        || (current.hasAttribute?.("contenteditable") && current.getAttribute("contenteditable") !== "false")
        || current.hasAttribute?.("hidden") || current.hasAttribute?.("inert")
        || current.getAttribute?.("aria-hidden") === "true" || current.hasAttribute?.("data-zeta-probe-owned")) return false;
      const style = doc.defaultView?.getComputedStyle?.(current);
      if (style?.display === "none" || ["hidden", "collapse"].includes(style?.visibility)) return false;
    }
    return true;
  }
  function recommendedControlName(node, doc) {
    const labelled = (node.getAttribute?.("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map(id => clean(doc.getElementById?.(id)?.textContent)).filter(Boolean).join(" ");
    return clean(node.getAttribute?.("aria-label") || labelled || node.getAttribute?.("title") || node.textContent).replace(/\s+/g, " ");
  }
  function recommendedButtons(scope, doc, label) {
    return [...scope.querySelectorAll("button")].filter(node => recommendedVisible(node, doc)
      && recommendedControlName(node, doc) === label);
  }
  function chooserHeadings(doc) {
    return [...doc.querySelectorAll(HEADINGS)].filter(node => recommendedVisible(node, doc)
      && clean(node.textContent).replace(/\s+/g, " ") === PROFILE_CHOOSER_TITLE);
  }
  // The first scene and an ordinary chat share a scroll control. Only the
  // former has the skip action. Never click skip, a profile, or a message.
  function findFirstSceneScroll(doc) {
    if (!doc?.querySelectorAll) return null;
    let url;
    try { url = new URL(doc.location?.href); } catch { return null; }
    const trusted = value => value.protocol === "https:" && !value.username && !value.password && !value.port
      && (value.hostname === "zeta-ai.io" || value.hostname.endsWith(".zeta-ai.io"));
    if (url.origin === "https://frame.pingpong.ai") {
      if (url.username || url.password || !/^\/v[12]\/index\.html$/.test(url.pathname)
        || !/^zeta-scene-/.test(doc.defaultView?.name || "")) return null;
      const host = new URLSearchParams(url.hash.slice(1)).get("host");
      try { if (host !== null && !trusted(new URL(host))) return null; } catch { return null; }
    } else if (!trusted(url) || !/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?rooms\/[\w-]+\/?$/.test(url.pathname)) return null;
    if (chooserHeadings(doc).length || [...doc.querySelectorAll('[role="dialog"], dialog')].some(node => recommendedVisible(node, doc))) return null;
    const scrolls = recommendedButtons(doc, doc, "Scroll to latest messages");
    if (scrolls.length !== 1 || recommendedButtons(doc, doc, "첫 장면 없이 시작").length !== 1) return null;
    const scroll = scrolls[0];
    return !scroll.disabled && scroll.getAttribute?.("aria-disabled") !== "true"
      && typeof scroll.click === "function" ? scroll : null;
  }
  function recommendedCards(doc) {
    if (!doc?.querySelectorAll) return null;
    const headings = chooserHeadings(doc);
    if (!headings.length) return null;
    if (headings.length !== 1) throw new Error("추천 대화 프로필 선택 화면이 여러 개입니다. 현재 화면 하나에서 다시 불러와 주세요.");
    const details = recommendedButtons(doc, doc, "Show profile details")
      .filter(button => !button.closest?.('[role="group"][aria-label="My chat profiles"]'));
    if (!details.length) return null;
    const cards = details.map(button => {
      for (let scope = button.parentElement; scope && scope !== doc.body; scope = scope.parentElement) {
        if (typeof scope.querySelectorAll !== "function") continue;
        const toggles = recommendedButtons(scope, doc, "Show profile details");
        if (toggles.length !== 1 || toggles[0] !== button) continue;
        const selects = [...scope.querySelectorAll("button")].filter(node => recommendedVisible(node, doc)
          && clean(node.textContent) === "선택");
        const edits = recommendedButtons(scope, doc, "Edit chat profile");
        if (edits.length === 1 && selects.length === 1
          && recommendedCardLines({ root: scope }, doc).length >= 2) return { root: scope, button };
      }
      throw new Error("추천 대화 프로필의 카드 경계를 확인하지 못했습니다. 일부 프로필만 가져오지 않았습니다.");
    });
    if (new Set(cards.map(card => card.root)).size !== cards.length) {
      throw new Error("추천 대화 프로필을 각각 구분하지 못했습니다. 일부 프로필만 가져오지 않았습니다.");
    }
    return cards;
  }
  function recommendedCardLines(card, doc) {
    let text = "", nodes = 0;
    const append = value => {
      text += value;
      if (text.length > MAX_SCAN_CHARS) throw new RangeError("추천 대화 프로필이 너무 커서 읽기를 중단했습니다. 내용을 잘라내지 않았습니다.");
    };
    const walk = node => {
      if (++nodes > MAX_WALK_NODES) throw new RangeError("추천 대화 프로필의 요소가 너무 많아 읽기를 중단했습니다.");
      if (node.nodeType === 3) { append(node.nodeValue || ""); return; }
      if (node.nodeType !== 1 || !recommendedVisible(node, doc)
        || ["BUTTON", "IMG"].includes(node.tagName) || ["button", "img"].includes(node.getAttribute?.("role"))) return;
      const block = BLOCKS.has(node.tagName) || /^H[1-6]$/.test(node.tagName);
      if (block || node.tagName === "BR") append("\n");
      // Expanded Zeta cards replace their name heading with adjacent spans in
      // a flex column. Preserve those visual rows instead of joining name+role.
      const style = doc.defaultView?.getComputedStyle?.(node);
      const separateChildren = (style?.display === "flex" && /^column/.test(style.flexDirection || "")) || style?.display === "grid";
      for (const child of node.childNodes || []) {
        if (separateChildren && child.nodeType === 1) append("\n");
        walk(child);
        if (separateChildren && child.nodeType === 1) append("\n");
      }
      if (block) append("\n");
    };
    walk(card.root);
    return text.split("\n").map(clean).filter(Boolean);
  }
  function recommendedExpanded(card, doc) {
    const state = card.button.getAttribute?.("aria-expanded");
    if (state === "false") return false;
    const lines = recommendedCardLines(card, doc);
    if (lines.length > 2 || state === "true") return true;
    // A description is optional. Zeta also shows just the name and role when
    // collapsed, but expanding replaces the heading and image control with
    // adjacent name/role spans in a vertical column. Never infer this from
    // the two text lines alone.
    if (lines.length !== 2 || recommendedButtons(card.root, doc, "View image").length
      || [...card.root.querySelectorAll(HEADINGS)].some(node => recommendedVisible(node, doc))) return false;
    return [...card.root.querySelectorAll("span + span")].some(role => {
      const name = role.previousElementSibling;
      const layout = doc.defaultView?.getComputedStyle?.(role.parentElement);
      return layout?.display === "flex" && layout.flexDirection === "column"
        && recommendedVisible(name, doc) && recommendedVisible(role, doc)
        && clean(name.textContent) === lines[0] && clean(role.textContent) === lines[1];
    });
  }
  function readRecommendedProfiles(doc) {
    const cards = recommendedCards(doc);
    if (!cards) return null;
    const sections = cards.map((card, index) => {
      if (!recommendedExpanded(card, doc)) {
        throw new Error("접힌 추천 대화 프로필이 있습니다. 모든 상세 내용을 펼친 뒤 다시 불러와 주세요. 일부 프로필만 가져오지 않았습니다.");
      }
      const [name, role, ...description] = recommendedCardLines(card, doc);
      const summary = `[추천 대화 프로필 ${index + 1}]\n이름: ${name}\n기본 역할: ${role}`;
      return description.length ? `${summary}\n설명:\n${description.join("\n")}` : summary;
    });
    const text = sections.join("\n\n");
    if (text.length > MAX_SOURCE_CHARS) throw new RangeError("추천 대화 프로필의 합계가 40,000자를 초과했습니다. 일부 프로필을 제외하거나 내용을 잘라내지 않았습니다.");
    return { text, count: cards.length };
  }
  async function prepareRecommendedProfiles(doc, { isCurrent = () => true } = {}) {
    const location = doc.location?.href;
    const assertActive = () => {
      if (!isCurrent() || doc.location?.href !== location) throw new Error("추천 대화 프로필 읽기가 취소되었습니다.");
    };
    assertActive();
    const scroll = findFirstSceneScroll(doc);
    if (scroll) {
      // Scroll only once. An unfinished opening scene must not be mistaken
      // for a plot with no recommended profiles or an ordinary active chat.
      assertActive();
      scroll.click();
      for (let attempt = 0; attempt < 50; attempt++) {
        assertActive();
        if (chooserHeadings(doc).length) break;
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      assertActive();
      if (!chooserHeadings(doc).length) throw new Error("첫 장면 아래의 프로필 선택창이 아직 보이지 않습니다.");
    }
    let initial = recommendedCards(doc);
    if (!initial) return null; // The bridge polls while a frame/chooser is mounting.
    const identity = cards => cards.map(card => recommendedCardLines(card, doc).slice(0, 2).join("\n")).sort().join("\n\n");
    // React can mount the remaining cards after the first card becomes visible.
    // A changed set must settle before any detail toggles are touched.
    let signature = identity(initial);
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 120));
      assertActive();
      const next = recommendedCards(doc);
      if (!next) return null;
      const nextSignature = identity(next);
      initial = next;
      if (signature === nextSignature) break;
      if (attempt === 5) throw new Error("추천 대화 프로필 목록이 계속 바뀌고 있습니다.");
      signature = nextSignature;
    }
    const stamp = identity(initial), clicked = new Set();
    const current = () => {
      if (!isCurrent()) throw new Error("추천 대화 프로필 읽기가 취소되었습니다. 화면이나 목록을 확인하고 다시 불러와 주세요.");
      const cards = recommendedCards(doc);
      if (doc.location?.href !== location || !cards || cards.length !== initial.length || identity(cards) !== stamp) {
        throw new Error("추천 대화 프로필을 읽는 동안 화면이나 목록이 바뀌었습니다. 현재 화면에서 다시 불러와 주세요.");
      }
      return cards;
    };
    for (let index = 0; index < initial.length; index++) {
      const cards = current(), next = cards.find(card => !recommendedExpanded(card, doc));
      if (!next) return readRecommendedProfiles(doc);
      if (clicked.has(next.button) || next.button.disabled || next.button.getAttribute?.("aria-disabled") === "true"
        || typeof next.button.click !== "function") {
        throw new Error("추천 대화 프로필의 상세 내용을 펼치지 못했습니다. 모든 프로필을 펼친 뒤 다시 불러와 주세요.");
      }
      clicked.add(next.button);
      const before = cards.filter(card => recommendedExpanded(card, doc)).length;
      next.button.click();
      let expanded = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        const after = current();
        if (after.filter(card => recommendedExpanded(card, doc)).length > before) { expanded = true; break; }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (!expanded) throw new Error("추천 대화 프로필의 상세 내용을 끝까지 확인하지 못했습니다. 일부 프로필만 가져오지 않았습니다.");
    }
    current();
    return readRecommendedProfiles(doc);
  }

  // Observed Zeta PlotIntro uses a max-height section and a dedicated collapse
  // button. Reveal that section only; never click episode launch/chat buttons.
  async function prepareDocument(doc, value, { isCurrent = () => true } = {}) {
    if (!isCurrent()) throw new Error("에피소드 읽기가 취소되었습니다.");
    if (pageIdentity(value)?.kind !== "profile" || !doc?.querySelectorAll) return;
    const visible = node => node && !node.closest?.('[hidden], [aria-hidden="true"], [inert]')
      && node.getClientRects?.().length > 0;
    const roots = [...doc.querySelectorAll("#contents")].filter(visible);
    if (roots.length !== 1 || typeof roots[0].querySelectorAll !== "function") return;
    const intros = [...roots[0].querySelectorAll('[data-sentry-component="PlotIntro"]')].filter(visible);
    if (intros.length > 1) throw new Error("에피소드가 여러 개입니다. 사용할 에피소드 하나를 선택한 뒤 다시 불러와 주세요.");
    if (!intros.length) return;
    const sectionClipped = section => {
      // Zeta keeps a finite max-height after expansion. Use the rendered
      // overflow, allowing one CSS pixel for integer layout rounding.
      const { clientHeight, scrollHeight } = section;
      if (Number.isFinite(clientHeight) && clientHeight > 0
        && Number.isFinite(scrollHeight) && scrollHeight > 0) {
        return scrollHeight > clientHeight + 1;
      }
      // Without measurable geometry, keep the conservative cap check.
      const max = section.style?.maxHeight || "";
      return max && max !== "none" && Number.isFinite(parseFloat(max)) && parseFloat(max) > 0;
    };
    const intro = intros[0], sections = [...intro.querySelectorAll("section")].filter(visible);
    if (!sections.some(sectionClipped)) return;
    const buttons = [...intro.querySelectorAll("button")].filter(button => visible(button)
      && (button.getAttribute?.("data-sentry-source-file") === "PlotProfileCollapseButton.tsx"
        || button.querySelector?.('[data-sentry-source-file="PlotProfileCollapseButton.tsx"]')));
    if (buttons.length !== 1 || buttons[0].disabled || typeof buttons[0].click !== "function") {
      throw new Error("에피소드 일부가 접혀 있습니다. 에피소드를 펼친 뒤 다시 불러와 주세요. 일부 내용만 가져오지 않았습니다.");
    }
    buttons[0].click();
    // React may replace the section after its click handler. Re-read each time.
    const stillClipped = () => {
      const current = [...roots[0].querySelectorAll('[data-sentry-component="PlotIntro"]')].filter(visible);
      if (current.length !== 1) return true;
      return [...current[0].querySelectorAll("section")].filter(visible).some(sectionClipped);
    };
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if (!isCurrent()) throw new Error("에피소드 읽기가 취소되었습니다.");
      if (!stillClipped()) {
        await new Promise(resolve => setTimeout(resolve, 50));
        return;
      }
    }
    throw new Error("에피소드를 끝까지 펼치지 못했습니다. 펼친 상태에서 다시 불러와 주세요. 일부 내용만 가져오지 않았습니다.");
  }

  return Object.freeze({ MAX_SOURCE_CHARS, MAX_PROFILE_IMAGES, pageIdentity, parseVisibleSections, readDocument, prepareDocument,
    readRecommendedProfiles, prepareRecommendedProfiles, findFirstSceneScroll });
});
