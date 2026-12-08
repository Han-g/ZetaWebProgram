/* Remove one exact annotation phrase from human-readable text, never raw JSON or identifiers. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterTextCleanup = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const WORD = /[\p{L}\p{N}\p{M}_]/u;
  const LETTER = /[\p{L}\p{N}\p{M}]/u;
  const HORIZONTAL = /[^\S\r\n]/u;
  const PAIRS = new Map(Object.entries({
    "(": ")", "[": "]", "{": "}", "<": ">", "（": "）", "［": "］", "｛": "｝",
    "【": "】", "〔": "〕", "〈": "〉", "《": "》", "「": "」", "『": "』",
    "“": "”", "‘": "’", '"': '"', "'": "'", "`": "`", "*": "*", "_": "_", "~": "~"
  }));
  const CLOSING = new Set(PAIRS.values());
  // These are annotation decorations/separators. Shared brackets, quotes and
  // Markdown delimiters are removed only when they enclose this phrase alone.
  const DECORATION = /[※#＃＊!！?？:：;；.。…⋯·・|｜/\\\-–—•●○◎◆◇■□▪▫★☆✦✧✓✔▶▷►▸▹]/u;
  const LIST_SEPARATOR = /[,，、;；/|｜]/u;
  const before = (text, index) => [...text.slice(Math.max(0, index - 2), index)].at(-1) || "";
  const after = (text, index) => [...text.slice(index, index + 2)][0] || "";
  const horizontal = ch => !!ch && HORIZONTAL.test(ch);
  const word = ch => !!ch && WORD.test(ch);
  function boundaries(text, start, end) {
    if (LETTER.test(before(text, start)) || LETTER.test(after(text, end))) return false;
    if (before(text, start) !== "_" && after(text, end) !== "_") return true;
    // Paired Markdown underscores may wrap a label; identifier underscores may not.
    let left = start, right = end;
    while (text[left - 1] === "_") left--;
    while (text[right] === "_") right++;
    return start - left > 0 && start - left === right - end
      && !word(before(text, left)) && !word(after(text, right));
  }
  function span(text, begin, finish) {
    let start = begin, end = finish, changed;
    do {
      const oldStart = start, oldEnd = end;
      let left = start, right = end;
      while (horizontal(before(text, left))) left--;
      while (horizontal(after(text, right))) right++;
      const opening = before(text, left), closing = after(text, right);
      if (opening && PAIRS.get(opening) === closing) {
        start = left - opening.length; end = right + closing.length;
      }
      while (DECORATION.test(before(text, start)) && !LIST_SEPARATOR.test(before(text, start))) start -= before(text, start).length;
      while (DECORATION.test(after(text, end)) || LIST_SEPARATOR.test(after(text, end))) end += after(text, end).length;
      left = start; right = end;
      while (horizontal(before(text, left))) left--;
      while (horizontal(after(text, right))) right++;
      // Removing the last item in a shared parenthesis must not leave a dangling comma.
      if (LIST_SEPARATOR.test(before(text, left)) && (!after(text, right) || CLOSING.has(after(text, right)) || /[\r\n]/.test(after(text, right)))) {
        start = left - before(text, left).length;
      }
      changed = start !== oldStart || end !== oldEnd;
    } while (changed);
    return { start, end };
  }
  function remove(text, start, end) {
    let left = start, right = end;
    while (horizontal(before(text, left))) left--;
    while (horizontal(after(text, right))) right++;
    const previous = before(text, left), next = after(text, right);
    if (!previous || /[\r\n]/.test(previous)) {
      // Keep indentation and existing line breaks; discard only the label's following gap.
      return text.slice(0, start) + text.slice(right);
    }
    if (!next || /[\r\n]/.test(next)) return text.slice(0, left) + text.slice(right);
    if (PAIRS.has(previous) || CLOSING.has(next)) return text.slice(0, left) + text.slice(right);
    const space = left !== start || right !== end || (word(previous) && word(next)) ? " " : "";
    return text.slice(0, left) + space + text.slice(right);
  }
  function clean(value) {
    if (typeof value !== "string") throw new TypeError("정리할 추천 내용은 문자열이어야 합니다.");
    let result = value;
    // Re-scan only after a removal so adjacent/nested labels reach a stable form.
    // Every successful step shortens the text; ordinary text is returned verbatim.
    const phrase = /창작\s*제안/gu;
    let match;
    while ((match = phrase.exec(result))) {
      const end = match.index + match[0].length;
      if (!boundaries(result, match.index, end)) continue;
      const range = span(result, match.index, end);
      result = remove(result, range.start, range.end);
      phrase.lastIndex = 0;
    }
    return result;
  }
  return Object.freeze({ clean });
});
