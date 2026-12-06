/* Read-only DOM extraction for the Zeta message structure observed in December 2026. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMessageDOM = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const LOG_SELECTOR = '[role="log"][aria-label="Chat messages"]';
  const ROW_SELECTOR = '[data-key^="message-"]';
  const ZETA_ROW_SELECTOR = `${LOG_SELECTOR} ${ROW_SELECTOR}`;
  const OMIT_SELECTOR = 'button, [role="button"], input, textarea, select, script, style, template, noscript, svg, .caption1, [data-zeta-probe-owned]';
  const BLOCK_TAGS = new Set(["P", "DIV", "SECTION", "ARTICLE", "LI", "UL", "OL", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "TR"]);
  const ROLE_ATTRIBUTES = ["data-message-role", "data-role", "data-author", "data-sender-type"];
  const normalizeRole = value => ["user", "human"].includes(value) ? "user"
    : ["assistant", "ai", "bot"].includes(value) ? "assistant" : null;

  function isZetaRow(row) {
    return !!row?.matches?.(ROW_SELECTOR) && !!row.closest(LOG_SELECTOR);
  }

  function outermost(nodes) {
    const selected = new Set(nodes);
    return nodes.filter(node => {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (selected.has(parent)) return false;
      }
      return true;
    });
  }

  function legacyContainerSelector(value) {
    const parts = value.replace(/'/g, '"').replace(/\s+/g, "").split(",").sort();
    return parts.length === 2 && parts[0] === ".swiper-slide-active"
      && parts[1] === ':scope>[id^="message-"]';
  }

  function readMessage(row, { textSelector = "", idAttribute = "" } = {}) {
    textSelector = String(textSelector || "").trim();
    idAttribute = String(idAttribute || "").trim();
    const zeta = isZetaRow(row);
    const warnings = [];
    const autoText = !textSelector || (zeta && legacyContainerSelector(textSelector));
    const result = {
      text: "", role: "unknown", id: null, idAttribute: null,
      mode: `${zeta ? "zeta" : "generic"}-${autoText ? "auto" : "custom"}`,
      warnings, blockCount: 0, roleEvidence: "발화자 근거 없음", canRead: false, variantKey: null
    };
    const attributes = idAttribute ? [idAttribute]
      : zeta ? ["data-key", "data-message-id", "data-messageid"] : ["data-message-id", "data-messageid"];
    for (const attribute of attributes) {
      const value = row.getAttribute(attribute);
      if (value) { result.id = value; result.idAttribute = attribute; break; }
    }

    // No viewport checks: virtualized rows may be mounted outside the visible area.
    const excludedCache = new WeakMap();
    const excluded = node => {
      if (!node || node.nodeType !== 1) return false;
      if (excludedCache.has(node)) return excludedCache.get(node);
      const style = node.ownerDocument.defaultView?.getComputedStyle(node);
      const own = node.matches(OMIT_SELECTOR) || node.hasAttribute("hidden")
        || node.getAttribute("aria-hidden") === "true" || style?.display === "none"
        || style?.visibility === "hidden" || style?.visibility === "collapse";
      const value = own || excluded(node.parentElement);
      excludedCache.set(node, value);
      return value;
    };
    const owned = node => !zeta || node.closest(ROW_SELECTOR) === row;
    const usable = node => owned(node) && !excluded(node);

    let scope = row;
    if (zeta) {
      const slides = [...row.querySelectorAll(".swiper-slide")].filter(node => {
        const ancestorSlide = node.parentElement?.closest(".swiper-slide");
        return owned(node) && (!ancestorSlide || !row.contains(ancestorSlide));
      });
      if (slides.length) {
        const active = slides.filter(node => node.classList.contains("swiper-slide-active") && usable(node));
        if (active.length !== 1) {
          warnings.push(active.length ? "활성 답변 슬라이드가 여러 개여서 본문 읽기를 보류합니다."
            : "활성 답변 슬라이드가 없어 본문 읽기를 보류합니다.");
          return result;
        }
        scope = active[0];
        const slideIndex = scope.getAttribute("data-swiper-slide-index");
        result.variantKey = slideIndex === null ? `slide:${slides.indexOf(scope)}` : `slide-index:${slideIndex}`;
      }
    }
    const inScope = node => node === scope || scope.contains(node);
    const chatBlocks = zeta ? [...scope.querySelectorAll(".chat")].filter(usable) : [];

    const roleEvidence = new Map();
    for (const attribute of ROLE_ATTRIBUTES) {
      const role = normalizeRole(row.getAttribute(attribute)?.toLowerCase());
      if (role) roleEvidence.set(role, `명시적 ${attribute} 속성`);
    }
    if (zeta) {
      for (const block of chatBlocks) {
        const bubble = block.closest(".message-context-menu-trigger");
        if (!bubble || !inScope(bubble)) continue;
        if (bubble.classList.contains("bg-bubble-user")) roleEvidence.set("user", "사용자 말풍선 bg-bubble-user");
        if (bubble.classList.contains("self-start")) roleEvidence.set("assistant", "AI 말풍선 self-start");
        if (bubble.classList.contains("bg-gray-main") && block.classList.contains("text-gray-200")) {
          roleEvidence.set("assistant", "AI 서술 블록 bg-gray-main / text-gray-200");
        }
      }
    }
    if (roleEvidence.size === 1) {
      [result.role, result.roleEvidence] = [...roleEvidence.entries()][0];
    } else if (roleEvidence.size > 1) {
      result.roleEvidence = "사용자와 AI 발화자 근거 충돌";
      warnings.push("사용자·AI 표시가 충돌하여 발화자를 미확인으로 남깁니다.");
    }

    let blocks;
    if (autoText) {
      if (zeta) blocks = chatBlocks;
      else {
        blocks = [...row.querySelectorAll(".message-text")].filter(usable);
        if (!blocks.length) blocks = usable(row) ? [row] : [];
      }
    } else {
      try {
        const matches = [...row.querySelectorAll(textSelector)].filter(usable);
        blocks = matches.flatMap(node => {
          if (zeta && node.contains(scope)) node = scope;
          if (!inScope(node)) return [];
          if (!zeta || node.matches(".chat")) return [node];
          const innerChats = [...node.querySelectorAll(".chat")].filter(usable);
          return innerChats.length ? innerChats : [node];
        });
      } catch {
        warnings.push("본문 선택자 문법이 잘못되어 읽기를 보류합니다.");
        return result;
      }
      if (zeta && chatBlocks.some(chat => !blocks.some(block => block === chat || block.contains(chat)))) {
        warnings.push("사용자 지정 본문 선택자가 일부 본문 블록을 포함하지 않습니다.");
      }
    }
    blocks = outermost([...new Set(blocks)]);
    // querySelectorAll is in DOM order. Narrowing overlapping containers can repeat
    // nodes, so sort the unique nodes without deduplicating their textual content.
    blocks.sort((left, right) => left === right ? 0 : (left.compareDocumentPosition(right) & 4) ? -1 : 1);

    const readText = node => {
      if (node.nodeType === 3) return node.nodeValue || "";
      if (node.nodeType !== 1 || !usable(node)) return "";
      if (zeta && node.matches(".swiper-slide") && node !== scope && !node.classList.contains("swiper-slide-active")) return "";
      if (node.tagName === "BR") return "\n";
      const content = [...node.childNodes].map(readText).join("");
      return BLOCK_TAGS.has(node.tagName) ? `\n${content}\n` : content;
    };
    const texts = blocks.map(block => readText(block).replace(/\r\n?/g, "\n")
      .replace(/[\t ]+\n/g, "\n").replace(/\n[\t ]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
    result.blockCount = texts.filter(Boolean).length;
    result.text = texts.filter(Boolean).join("\n\n");
    result.canRead = result.text.length > 0;
    if (!result.canRead) warnings.push("읽을 수 있는 본문 블록이 없습니다. 생성 중이거나 선택자 조정이 필요합니다.");
    return result;
  }

  return Object.freeze({ ZETA_ROW_SELECTOR, isZetaRow, readMessage });
});
