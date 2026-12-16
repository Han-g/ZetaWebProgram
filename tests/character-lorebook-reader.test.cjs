"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Reader = require("../extension/src/character-lorebook-reader.js");

const profile = "https://zeta-ai.io/ko/plots/test/profile";
const link = number => `https://zeta-ai.io/ko/lorebooks/book-${number}`;
function el(tag, children, attrs = {}) {
  const item = {
    tagName: tag.toUpperCase(), nodeType: 1,
    getAttribute: name => attrs[name] ?? null, hasAttribute: name => Object.hasOwn(attrs, name),
    matches: () => ["LOG", "TEXTAREA", "SCRIPT"].includes(item.tagName) || attrs.hidden,
    getClientRects: () => [{}], childNodes: [],
    querySelectorAll: selector => selector === "a[href]" ? item.childNodes.filter(node => node.tagName === "A") : []
  };
  item.childNodes = [children].flat().map(child => {
    const node = typeof child === "string" ? { nodeType: 3, nodeValue: child } : child;
    node.parentElement = item; return node;
  });
  item.innerText = item.childNodes.map(n => n.nodeValue || n.innerText).join("\n");
  return item;
}
const doc = root => ({ querySelectorAll: sel => sel === "#contents" ? [root] : [] });
function info({ number = 1, body = "밤에는 등불을 켠다.", footer = true, selected = true } = {}) {
  return el("main", [
    el("button", "플롯 연결"), el("h1", `왕국 ${number}`), el("p", "대화량 11만"), el("a", "@작가"),
    el("button", "설정집 정보", { "aria-selected": String(selected) }),
    el("button", "연결 플롯"), el("p", "규칙"), el("div", [el("span", "야간"), el("span", "등불")], { display: "flex" }),
    el("p", body), el("textarea", "입력 중인 값"), el("script", "숨은 데이터"), el("log", "숨은 채팅"),
    el("p", "숨은 설정", { hidden: true }), el("button", "삭제"),
    ...(footer ? [el("div", "출시일 2026.01.01 / 수정일 2026.01.02")] : []),
    el("p", "연결 플롯 7"), el("a", "다른 작품", { href: "/ko/plots/other/profile" })
  ]);
}
test("only the visible bounded lorebook body and its trigger words are captured", () => {
  const rendered = { ...doc(info()), defaultView: { getComputedStyle: node => ({ display: node.getAttribute("display") }) } };
  const text = Reader.readDocument(rendered, link(1) + "?tab=details", "왕국 1\n간략 요약");
  assert.deepEqual(text, { url: link(1), title: "왕국 1", text: "규칙\n야간\n등불\n밤에는 등불을 켠다." });
  for (const root of [info({ footer: false }), info({ selected: false }), info({ number: 2 })]) {
    assert.equal(Reader.readDocument(doc(root), link(1), "왕국 1\n간략 요약"), null);
  }
  assert.equal(Reader.readDocument(null, profile), null);
  assert.throws(() => Reader.readDocument(doc(info({ body: "글".repeat(50001) })), link(1)), /50,000/);
});

function fixture({ count = 2, fromBook = false, onClick, onPause, renderBook = number => info({ number }) } = {}) {
  let root, clock = 0, original = fromBook ? link(1) : profile + "?fromRoom=true";
  const clicks = [], backs = [], listeners = new Map();
  const win = {
    location: { href: original }, addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name), history: { back() {
      backs.push(win.location.href); win.location.href = original;
      root = renderProfile();
    } }
  };
  win.top = win;
  const urls = Array.from({ length: count }, (_, i) => link(i + 1));
  function renderProfile() {
    return el("main", [
      ...urls.map((url, i) => {
        const card = el("a", `왕국 ${i + 1}\n소개`, { href: url });
        card.click = () => {
          clicks.push(url);
          win.location.href = url;
          root = renderBook(i + 1);
          onClick?.(win, i);
        };
        return card;
      }),
      el("a", "유사 링크", { href: urls[0], target: "_blank" }),
      el("a", "제3자 링크", { href: urls[0].replace("zeta-ai.io", "example.com") }),
      el("a", "숨은 링크", { href: urls[0], hidden: true })
    ]);
  }
  root = fromBook ? renderBook(1) : renderProfile();
  const config = {
    doc: { querySelectorAll: selector => doc(root).querySelectorAll(selector) }, win, active: () => true,
    now: () => clock, pause: async ms => { clock += ms; onPause?.(win, listeners); },
    sources: (fromBook ? [link(1)] : [profile, ...urls]).map(url => ({ url }))
  };
  return { config, win, clicks, backs, listeners, original, urls };
}
test("reads five cards through the profile SPA in order, rebinding cards after each return", async () => {
  const f = fixture({ count: 5 });
  const result = await Reader.collect(f.config);
  assert.deepEqual(result.books.map(item => item.url), f.urls);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(f.clicks, f.urls);
  assert.deepEqual(f.backs, f.urls);
  assert.equal(f.win.location.href, f.original);
  assert.equal(f.listeners.size, 0);
});
test("invalid bounds and oversized bodies retain their links without suppressing other sources", async () => {
  const f = fixture({ count: 3, renderBook: number => {
    if (number === 1) return info({ number, footer: false });
    if (number === 2) return info({ number, body: "책".repeat(50001) });
    return info({ number });
  } });
  const { books, failures } = await Reader.collect(f.config);
  assert.deepEqual(books.map(item => item.url), [link(3)]);
  assert.equal(failures.length, 2);
  assert.match(failures[1], /50,000/);
  assert.deepEqual(f.backs, f.urls);
});
test("standalone book read does not navigate, and an unrelated page is never read or navigated back from", async () => {
  const standalone = fixture({ fromBook: true });
  assert.equal((await Reader.collect(standalone.config)).books[0].url, link(1));
  assert.deepEqual(standalone.clicks, []); assert.deepEqual(standalone.backs, []);
  for (const scenario of [
    { onClick(win) { win.location.href = profile + "/wrong"; } },
    { onPause(win) { win.location.href = link(2); } }
  ]) {
    const f = fixture(scenario);
    await assert.rejects(Reader.collect(f.config), /화면이 바뀌었습니다/);
    assert.deepEqual(f.backs, []); assert.equal(f.listeners.size, 0);
  }
});
test("trusted input and cancelled collection interrupt reading before history.back", async () => {
  for (const event of ["pointerdown", "keydown", "lock"]) {
    let active = true;
    const f = fixture({ onPause(win, listeners) {
      if (event === "lock") active = false;
      else listeners.get(event)({ isTrusted: true });
    } });
    f.config.active = () => active;
    await assert.rejects(Reader.collect(f.config), event === "lock" ? /연결이 종료/ : /화면 조작/);
    assert.deepEqual(f.backs, []); assert.equal(f.listeners.size, 0);
  }
});
test("wrong origin, foreign profile, and too many links are rejected without navigation", async () => {
  const origin = fixture(), changed = fixture();
  origin.config.sources[1].url = "https://other.zeta-ai.io/ko/lorebooks/book-1";
  changed.config.sources[0].url = "https://zeta-ai.io/ko/plots/not-this-work/profile";
  for (const f of [origin, changed, fixture({ count: 6 })]) {
    await assert.rejects(Reader.collect(f.config), /화면이 바뀌었습니다/);
    assert.deepEqual(f.clicks, []); assert.deepEqual(f.backs, []);
  }
});
test("a replaced history entry cannot be used to navigate back past the profile", async () => {
  const f = fixture();
  f.win.navigation = { currentEntry: { index: 4 } };
  await assert.rejects(Reader.collect(f.config), /1번 설정집.*방문 기록/);
  assert.deepEqual(f.backs, []);
});

// Simulate a full history list. After the first card, later pushes overwrite
// the forward list left by history.back instead of evicting another page.
function navigationFixture({ count = 1, mutate, onPause } = {}) {
  let entries, current;
  const f = fixture({ count, onPause, onClick(win, i) {
    entries.splice(current.index + 1);
    if (entries.length === 50) entries.shift();
    entries.forEach((item, index) => { item.index = index; });
    current = { key: "book-" + i, url: win.location.href, index: entries.length };
    entries.push(current);
    mutate?.(entries, current);
  } });
  entries = Array.from({ length: 49 }, (_, index) => ({ key: "earlier-" + index, index, url: profile }));
  current = { key: "source", url: f.original, index: 49 };
  entries.push(current);
  f.win.navigation = { get currentEntry() { return current; }, entries: () => entries.slice() };
  const back = f.win.history.back;
  f.win.history.back = () => { current = entries[current.index - 1]; back(); };
  return f;
}
test("a capped index with the exact original profile immediately before each book allows safe return", async () => {
  const f = navigationFixture({ count: 5 });
  const result = await Reader.collect(f.config);
  assert.deepEqual(result.books.map(book => book.url), f.urls);
  assert.deepEqual(f.backs, f.urls);
  assert.equal(f.win.navigation.currentEntry.key, "source");
  assert.equal(f.win.navigation.currentEntry.index, 48);
  assert.equal(f.win.location.href, f.original);
});
test("a replaced book route, changed previous key or URL, or unreadable history prevents back", async () => {
  for (const mutate of [
    (entries, current) => { current.key = "source"; },
    entries => { entries.at(-2).key = "another-profile-entry"; },
    entries => { entries.at(-2).url = profile; },
    entries => { entries.at(-1).url = link(2); },
    entries => { entries.length = 0; }
  ]) {
    const f = navigationFixture({ mutate });
    await assert.rejects(Reader.collect(f.config), /1번 설정집.*방문 기록/);
    assert.deepEqual(f.backs, []);
  }
});
test("the return entry is checked again if history changes while reading the same URL", async () => {
  const f = navigationFixture({ onPause(win) {
    win.navigation.entries().at(-2).key = "unrelated";
  } });
  await assert.rejects(Reader.collect(f.config), /방문 기록/);
  assert.deepEqual(f.backs, []);
});
