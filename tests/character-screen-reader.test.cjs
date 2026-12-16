"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Reader = require("../extension/src/character-screen-reader.js");
const profileUrl = "https://zeta-ai.io/ko/plots/test-character/profile?fromRoom=true#details";
const bookUrl = "https://zeta-ai.io/ko/lorebooks/test-book";
const token = (text, kind = "text", href) => ({ text, kind, ...(href ? { href } : {}) });
const heading = text => token(text, "heading");
const control = text => token(text, "control");
const link = (text, href) => token(text, "link", href);

test("profile and discovered lorebook URLs are canonical across SPA routes and trailing slashes", () => {
  const profile = "https://zeta-ai.io/en/plots/example/profile";
  const lorebook = "https://zeta-ai.io/en/lorebooks/example";
  const result = Reader.parseVisibleSections([heading("소개"), token("도시"), heading("캐릭터"), token("기록관"),
    heading("설정집"), link("세계관", lorebook + "/"), heading("댓글")], profile + "/?fromRoom=true");
  assert.equal(result.sourceUrl, profile);
  assert.deepEqual(result.lorebookUrls, [lorebook]);
  assert.equal(Reader.pageIdentity(lorebook + "/").sourceUrl, lorebook);
});
function profileTokens() {
  return [heading("소라"), control("설정집"), control("댓글 30"), token("제작자"),
    heading("소개"), token("별빛 항구의 기록관"), token("기계는 존재하지 않는다."),
    heading("캐릭터"), heading("소라"), token("은빛 눈\n역할: 기록관"), heading("루온"), token("역할: 안내인"),
    heading("설정집"), link("설정집 카드 · 대화량 300만", bookUrl), heading("에피소드"), token("대화 전문"),
    heading("댓글"), token("댓글 내용"), heading("추천 플롯"), token("무관한 인물")];
}
function bookTokens() {
  return [token("제목"), token("연결 플롯 7"), control("설정집 정보"), control("연결 플롯"),
    token("밤의 규칙"), token("별빛, 밤"), token("밤에는 등불을 켠다."), token("서술 규칙"), token("관찰 가능한 사건만 기록한다."),
    token("출시일 2026.01.01 / 수정일 2026.01.02"), token("연결 플롯 7"), link("무관한 추천 캐릭터", "/ko/plots/other/profile")];
}

test("profile reads episode alongside optional settings without cards or comments", () => {
  const result = Reader.parseVisibleSections(profileTokens(), profileUrl);
  assert.equal(result.kind, "profile");
  assert.equal(result.fields.concept, "별빛 항구의 기록관\n기계는 존재하지 않는다.");
  assert.equal(result.fields.character, "소라\n은빛 눈\n역할: 기록관\n루온\n역할: 안내인");
  assert.equal(result.fields.worldbook, "");
  assert.equal(result.fields.episode, "대화 전문");
  assert.deepEqual(result.lorebookUrls, [bookUrl]);
  assert.equal(result.sourceUrl, "https://zeta-ai.io/ko/plots/test-character/profile");
  assert.ok(!JSON.stringify(result.fields).includes("댓글"));
  assert.ok(!JSON.stringify(result.fields).includes("300만"));
});

test("ambiguous or unbounded profile sections are explicitly omitted", () => {
  const duplicate = profileTokens();
  duplicate.splice(6, 0, heading("소개"), token("다른 소개"));
  const result = Reader.parseVisibleSections(duplicate, profileUrl);
  assert.equal(result.fields.concept, "");
  assert.match(result.fields.character, /안내인/);
  assert.ok(result.warnings.some(value => /여러 개/.test(value)));
  const unbounded = Reader.parseVisibleSections([heading("캐릭터"), token("이름만 보임")], profileUrl);
  assert.equal(unbounded.fields.character, "");
  assert.ok(unbounded.warnings.some(value => /끝을 확인/.test(value)));
});

test("only same-origin lorebook links in the settings section are returned", () => {
  const data = profileTokens();
  data.splice(14, 0, link("잘못된 도메인", "https://zeta-ai.io.evil.test/ko/lorebooks/secret"),
    link("다른 호스트", "https://other.zeta-ai.io/ko/lorebooks/other"), link("두 번째 설정집", "/ko/lorebooks/book-2?tracking=1"));
  data.push(link("추천영역 설정집", "/ko/lorebooks/not-related"));
  const result = Reader.parseVisibleSections(data, profileUrl);
  assert.deepEqual(result.lorebookUrls, [bookUrl, "https://zeta-ai.io/ko/lorebooks/book-2"]);
  assert.ok(!result.warnings.some(value => /5개를 초과/.test(value)));
});

test("profile accepts five unique lorebooks and reports six without discarding any link", () => {
  const data = profileTokens();
  data.splice(14, 0, ...[2, 3, 4, 5].map(index => link(`설정집 ${index}`, `/ko/lorebooks/book-${index}`)), link("중복 카드", bookUrl));
  const result = Reader.parseVisibleSections(data, profileUrl);
  assert.equal(result.lorebookUrls.length, 5);
  assert.deepEqual(result.warnings, []);
  data.splice(14, 0, link("설정집 6", "/ko/lorebooks/book-6"));
  const overflow = Reader.parseVisibleSections(data, profileUrl);
  assert.equal(overflow.lorebookUrls.length, 6);
  assert.ok(overflow.warnings.some(value => /5개를 초과/.test(value)));
});

test("lorebook supplies only its canonical link, never body entries or recommended plots", () => {
  const result = Reader.parseVisibleSections(bookTokens(), bookUrl);
  assert.equal(result.kind, "lorebook");
  assert.equal(result.fields.worldbook, "");
  assert.equal(result.fields.concept, "");
  assert.equal(result.fields.character, "");
  assert.deepEqual(result.lorebookUrls, [bookUrl]);
  assert.match(result.warnings[0], /링크만 수집.*본문은 읽지/);
});

test("lorebook body size and layout do not affect link collection or imply content verification", () => {
  for (const data of [[], [token("본문".repeat(200001))], bookTokens(),
    [{ get text() { throw new Error("Body must never be inspected"); } }]]) {
    const result = Reader.parseVisibleSections(data, bookUrl);
    assert.equal(result.fields.worldbook, "");
    assert.deepEqual(result.lorebookUrls, [bookUrl]);
    assert.match(result.warnings[0], /본문은 읽지 않았습니다/);
  }
});

test("unknown routes and deceptive URLs never fall back to chat or page text", () => {
  for (const url of ["https://zeta-ai.io/ko/rooms/test", "https://frame.pingpong.ai/ko/plots/test/profile",
    "http://zeta-ai.io/ko/plots/test/profile", "https://zeta-ai.io.evil.test/ko/plots/test/profile",
    "https://name@zeta-ai.io/ko/plots/test/profile", "https://zeta-ai.io:444/ko/plots/test/profile"]) {
    const result = Reader.parseVisibleSections(profileTokens(), url);
    assert.equal(result.kind, "unsupported");
    assert.deepEqual(result.fields, { concept: "", worldbook: "", character: "", episode: "", recommendedProfile: "" });
    assert.equal(result.sourceUrl, "");
  }
});

test("selected source exceeding 40000 characters is rejected without truncation", () => {
  const data = [heading("소개"), token("가".repeat(40001)), heading("캐릭터"), token("은빛 눈"), heading("에피소드")];
  assert.throws(() => Reader.parseVisibleSections(data, profileUrl), /40,000자/);
});

// A minimal tree harness tests the real DOM walker without a browser dependency.
class Element {
  constructor(tag, attrs = {}, children = []) {
    this.nodeType = 1; this.tagName = tag.toUpperCase(); this.attrs = attrs; this.childNodes = [];
    this.style = attrs.style || {}; this.parentElement = null; this.currentSrc = attrs.currentSrc || "";
    for (const child of children) this.append(child);
  }
  append(child) {
    const node = typeof child === "string" ? { nodeType: 3, nodeValue: child } : child;
    node.parentElement = this; this.childNodes.push(node);
  }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
  getClientRects() { return this.attrs.noLayout ? [] : [{}]; }
  matches() {
    return ["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "INPUT", "TEXTAREA", "SELECT", "SVG"].includes(this.tagName)
      || this.hasAttribute("data-zeta-probe-owned") || this.attrs.role === "log" || String(this.attrs["data-key"] || "").startsWith("message-")
      || (this.hasAttribute("contenteditable") && this.attrs.contenteditable !== "false");
  }
}
const e = (tag, text, attrs = {}) => new Element(tag, attrs, Array.isArray(text) ? text : [text]);
function documentFor(roots) {
  return { querySelectorAll: selector => { assert.equal(selector, "#contents"); return roots; },
    defaultView: { getComputedStyle: node => node.style } };
}

test("DOM reader omits hidden ancestors, editor values, chat and its own panel", () => {
  const root = e("main", [e("h2", "소개"), e("p", "표시된 컨셉"),
    e("div", [e("p", "숨은 설정")], { hidden: "" }), e("p", "CSS 숨김", { style: { display: "none" } }),
    e("div", [e("p", "클립보드 내용")], { "data-zeta-probe-owned": "" }),
    e("textarea", "입력창 비밀"), e("div", "편집 값", { contenteditable: "true" }),
    e("div", "대화 본문", { role: "log" }), e("h2", "캐릭터"), e("p", "보이는 캐릭터"),
    e("h2", "설정집"), e("a", "카드", { href: bookUrl }), e("h2", "에피소드"), e("p", "시작 장면"),
    e("h2", "댓글"), e("p", "읽지 않을 장문".repeat(50000))], { id: "contents" });
  const result = Reader.readDocument(documentFor([root]), profileUrl);
  assert.equal(result.fields.concept, "표시된 컨셉");
  assert.equal(result.fields.character, "보이는 캐릭터");
  assert.equal(result.fields.episode, "시작 장면");
  assert.deepEqual(result.lorebookUrls, [bookUrl]);
});

test("lorebook link reading never traverses DOM, including huge or unloaded pages", () => {
  const doc = new Proxy({}, { get() { throw new Error("No DOM access for link-only lorebook"); } });
  const result = Reader.readDocument(doc, bookUrl + "/?tracking=1#chapter");
  assert.equal(result.sourceUrl, bookUrl);
  assert.deepEqual(result.fields, { concept: "", worldbook: "", character: "", episode: "", recommendedProfile: "" });
  assert.deepEqual(result.lorebookUrls, [bookUrl]);
});

test("profile DOM reader still rejects missing or multiple visible roots", () => {
  const root = e("main", [e("h2", "소개"), e("p", "도시"), e("h2", "캐릭터"), e("p", "기록관"), e("h2", "에피소드")]);
  for (const roots of [[], [root, root]]) {
    const result = Reader.readDocument(documentFor(roots), profileUrl);
    assert.equal(result.fields.concept, "");
    assert.match(result.warnings[0], /하나로 확인/);
  }
});

const imageUrl = (name, query = "w=828&q=75&f=webp") => `https://image.zeta-ai.io/profile-image/test-character/${name}.webp?${query}`;
const picture = (alt, url, attrs = {}) => e("img", [], { alt, src: url, ...attrs });
function profileDOM(before = [], characters = [], after = []) {
  return e("main", [...before, e("h2", "소개"), e("p", "밤의 도시"), e("h2", "캐릭터"), ...characters,
    e("p", "여러 기록관이 함께 일한다."), e("h2", "설정집"), e("a", "설정집", { href: bookUrl }),
    e("h2", "에피소드"), ...after], { id: "contents" });
}

test("DOM reader picks the unblurred rendered cover and uses its currentSrc, not avatars or hidden images", () => {
  const cover = picture("cover image", imageUrl("fallback"), { currentSrc: imageUrl("cover") });
  const root = profileDOM([picture("cover image blurred", imageUrl("blur")), e("button", [cover]),
    picture("Creator avatar", imageUrl("avatar")), e("div", [picture("cover image", imageUrl("hidden"))], { hidden: "" }),
    picture("cover image", imageUrl("no-layout"), { noLayout: true })]);
  const result = Reader.readDocument(documentFor([root]), profileUrl);
  assert.deepEqual(result.profileImage, { url: imageUrl("cover"), sourceUrl: Reader.pageIdentity(profileUrl).sourceUrl, label: "캐릭터 프로필 이미지 1" });
  assert.deepEqual(result.profileImages, [result.profileImage]);
  assert.equal(result.fields.concept, "밤의 도시");
});

test("multi-character profile images are named, bounded by the character section and deduplicated across responsive sizes", () => {
  const root = profileDOM([], [e("h3", "루나"), e("button", [picture("Profile image of 루나", imageUrl("luna-1"))]),
    picture("Profile image of 루나", imageUrl("luna-1", "w=384")), picture("Profile image of 루나", imageUrl("luna-2")),
    e("h3", "실바라"), picture("Profile image of 실바라", imageUrl("silvara-1")),
    picture("avatar", imageUrl("avatar")), picture("cover image blurred", imageUrl("blur")),
    e("div", [picture("Profile image of 숨김", imageUrl("hidden"))], { style: { display: "none" } })],
  [picture("Profile image of 댓글", imageUrl("comment")), e("h2", "추천 플롯"), picture("Profile image of 추천", imageUrl("recommended"))]);
  const outsideModal = picture("Profile image of 확대 모달", imageUrl("modal"));
  const doc = documentFor([root]); doc.modal = outsideModal; // It is not part of #contents.
  const result = Reader.readDocument(doc, profileUrl);
  assert.deepEqual(result.profileImages.map(image => image.label), ["루나 · 프로필 이미지 1", "루나 · 프로필 이미지 2", "실바라 · 프로필 이미지 1"]);
  assert.equal(result.profileImage.url, imageUrl("luna-1"));
  assert.deepEqual(result.profileImages.map(image => image.url), [imageUrl("luna-1"), imageUrl("luna-2"), imageUrl("silvara-1")]);
});

test("cover remains the initial candidate while missing or unsafe images never prevent settings import", () => {
  const withCover = Reader.readDocument(documentFor([profileDOM([picture("cover image", imageUrl("cover"))],
    [picture("Profile image of 루나", imageUrl("luna"))])]), profileUrl);
  assert.equal(withCover.profileImages.length, 2);
  assert.equal(withCover.profileImage.url, imageUrl("cover"));
  for (const unsafe of ["javascript:alert(1)", "data:image/png;base64,x", "blob:https://zeta-ai.io/id", "http://image.zeta-ai.io/photo.jpg", "https://user:secret@image.zeta-ai.io/photo.jpg"]) {
    const result = Reader.readDocument(documentFor([profileDOM([picture("cover image", unsafe)])]), profileUrl);
    assert.equal(result.profileImage, undefined);
    assert.equal(result.profileImages, undefined);
    assert.equal(result.fields.concept, "밤의 도시");
    assert.ok(result.warnings.some(text => /이미지를 확인하지 못/.test(text)));
  }
  const loreRoot = e("main", [picture("cover image", imageUrl("book-cover")), e("button", "설정집 정보"),
    e("button", "연결 플롯"), e("p", "본문"), e("p", "출시일 2026.01.01")]);
  assert.equal(Reader.readDocument(documentFor([loreRoot]), bookUrl).profileImage, undefined);
});

test("profile image candidates stop at 40 with an explicit warning and preserve bounded labels", () => {
  const result = Reader.readDocument(documentFor([profileDOM([], Array.from({ length: 44 }, (_, index) =>
    picture(`Profile image of ${"루".repeat(110)}`, imageUrl(`candidate-${index}`))))]), profileUrl);
  assert.equal(result.profileImages.length, 40);
  assert.ok(result.profileImages.every(image => image.label.length <= 100));
  assert.ok(result.warnings.some(text => /40개를 초과/.test(text)));
});

test("observed plot-cover-image paths are supported while unrelated CDN paths cannot poison a settings handoff", () => {
  const cover = "https://image.zeta-ai.io/plot-cover-image/example-plot/first.webp?w=1080&q=90&f=webp";
  const secondCover = "https://image.zeta-ai.io/plot-cover-image/example-plot/second.jpeg";
  const root = profileDOM([picture("cover image", cover), picture("cover image", secondCover),
    picture("cover image", "https://image.zeta-ai.io/unrelated-image/unsafe.webp"),
    picture("cover image", "https://other.example/profile-image/plot/photo.webp")],
  [picture("Profile image of 루나", imageUrl("luna"))]);
  const result = Reader.readDocument(documentFor([root]), profileUrl);
  assert.deepEqual(result.profileImages.map(image => image.url), [cover, secondCover, imageUrl("luna")]);
  assert.deepEqual(result.profileImages.map(image => image.label), ["캐릭터 프로필 이미지 1", "캐릭터 프로필 이미지 2", "루나 · 프로필 이미지 1"]);
  assert.equal(result.profileImage.url, cover);
  assert.equal(result.fields.concept, "밤의 도시");
  assert.ok(result.warnings.some(text => /일부 후보를 제외/.test(text)));
});

test("episode-only profiles need no introduction, lorebook, or existing character", () => {
  const result = Reader.parseVisibleSections([heading("에피소드"), token("야간 도서관의 첫 만남"),
    token("사서가 금지 문서를 든 방문자에게 다가온다."), heading("댓글"), token("무관한 사용자 댓글")], profileUrl);
  assert.deepEqual(result.fields, { concept: "", worldbook: "", character: "",
    episode: "야간 도서관의 첫 만남\n사서가 금지 문서를 든 방문자에게 다가온다.", recommendedProfile: "" });
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.lorebookUrls, []);
});

test("different episode headings are not merged and one explicit selection is respected", () => {
  const episodes = [heading("에피소드"), heading("도서관"), token("문서를 발견한다."),
    heading("항구"), token("배가 도착한다."), heading("댓글")];
  const ambiguous = Reader.parseVisibleSections(episodes, profileUrl);
  assert.equal(ambiguous.fields.episode, "");
  assert.match(ambiguous.warnings.join("\n"), /여러 개.*합치지 않았습니다/);
  episodes[3].selected = true;
  assert.equal(Reader.parseVisibleSections(episodes, profileUrl).fields.episode, "항구\n배가 도착한다.");
  episodes[1].selected = true;
  assert.equal(Reader.parseVisibleSections(episodes, profileUrl).fields.episode, "");
});

test("visible episode speech blocks preserve speakers, narration and emphasis through comments", () => {
  const root = e("main", [e("div", [e("h3", "에피소드"), e("section", [
    e("div", [e("span", "지윤"), e("div", [e("p", ["문을 열고 ", e("em", "들어왔다.")]), e("p", [e("strong", "누구세요? "), "문서를 내려놔요."])])]),
    e("div", [e("span", "나"), e("div", [e("p", "저는 새 보존 담당자예요.")])])
  ], { "data-sentry-component": "PlotIntroMessages" })], { "data-sentry-component": "PlotIntro" }),
  e("h3", "댓글"), e("p", "설정에 넣지 않을 댓글")], { id: "contents" });
  const result = Reader.readDocument(documentFor([root]), profileUrl);
  assert.match(result.fields.episode, /지윤\n문을 열고 들어왔다\.\n누구세요\? 문서를 내려놔요\./);
  assert.match(result.fields.episode, /나\n저는 새 보존 담당자예요\./);
  assert.equal(result.fields.episode.includes("댓글"), false);
  assert.equal(result.fields.concept, "");
  assert.ok(!result.warnings.some(text => /소개|설정집/.test(text)));
});

test("episode text exceeding source limit is rejected whole rather than truncated", () => {
  assert.throws(() => Reader.parseVisibleSections([heading("에피소드"), token("가".repeat(40001)), heading("댓글")], profileUrl), /40,000자/);
});

test("observed comments heading inside a navigation anchor ends episode before comment cards", () => {
  const root = e("main", [e("h3", "에피소드"), e("div", [e("span", "지윤"),
    e("div", [e("p", "댓글이라는 단어가 포함된 실제 에피소드 대사"), e("p", "마지막 시작 대사까지 보존")])],
    { "data-sentry-component": "StaticIntroMessage" }),
    e("a", [e("h3", "댓글"), e("span", "3 전체보기")], { href: "/ko/plots/test-character/comments" }),
    e("article", [e("p", "이 댓글 작성자의 평가는 설정이 아님"), e("p", "거대한 댓글".repeat(50000))]),
    e("h3", "크리에이터 코멘트"), e("p", "추가 공지")], { id: "contents" });
  const result = Reader.readDocument(documentFor([root]), profileUrl);
  assert.equal(result.fields.episode, "지윤\n댓글이라는 단어가 포함된 실제 에피소드 대사\n마지막 시작 대사까지 보존");
  assert.equal(result.fields.episode.includes("전체보기"), false);
  assert.equal(result.fields.episode.includes("댓글 작성자"), false);
});

function expansionFixture({ clipped = true, button = true, expand = true, geometry = true,
  expandedMaxHeight = "none", replaceSection = false, expansionDelay = 0 } = {}) {
  let clicks = 0;
  let section = { style: { maxHeight: clipped ? "364px" : expandedMaxHeight }, getClientRects: () => [{}],
    ...(geometry ? { clientHeight: clipped ? 364 : 2606, scrollHeight: 2606 } : {}) };
  const finishExpansion = () => {
    const expanded = { ...section, style: { maxHeight: expandedMaxHeight }, ...(geometry ? { clientHeight: 2606 } : {}) };
    if (replaceSection) section = expanded;
    else Object.assign(section, expanded);
  };
  const toggle = { disabled: false, getClientRects: () => [{}], getAttribute: () => "PlotProfileCollapseButton.tsx",
    click() {
      clicks++;
      if (expand) {
        if (expansionDelay) setTimeout(finishExpansion, expansionDelay);
        else finishExpansion();
      }
    } };
  const intro = { getClientRects: () => [{}], querySelectorAll: selector => selector === "section" ? [section] : selector === "button" && button ? [toggle] : [] };
  const root = { getClientRects: () => [{}], querySelectorAll: () => [intro] };
  const doc = { querySelectorAll: () => [root] };
  return { doc, get section() { return section; }, clicks: () => clicks };
}

test("observed collapsed PlotIntro is expanded once before full episode collection", async () => {
  const f = expansionFixture();
  await Reader.prepareDocument(f.doc, profileUrl);
  assert.equal(f.clicks(), 1);
  assert.equal(f.section.style.maxHeight, "none");
  await Reader.prepareDocument(f.doc, profileUrl);
  assert.equal(f.clicks(), 1);
  const opened = expansionFixture({ clipped: false });
  await Reader.prepareDocument(opened.doc, profileUrl);
  assert.equal(opened.clicks(), 0);
});

test("missing episode expand control does not launch a chat or import partial content", async () => {
  const f = expansionFixture({ button: false });
  await assert.rejects(Reader.prepareDocument(f.doc, profileUrl), /일부 내용만 가져오지/);
  assert.equal(f.clicks(), 0);
  const nonProfile = expansionFixture();
  await Reader.prepareDocument(nonProfile.doc, bookUrl);
  assert.equal(nonProfile.clicks(), 0);
});

test("fully expanded finite max-height episode needs no collapse control", async () => {
  const f = expansionFixture({ clipped: false, button: false, expandedMaxHeight: "2606px" });
  await Reader.prepareDocument(f.doc, profileUrl);
  assert.equal(f.clicks(), 0);
  assert.equal(f.section.style.maxHeight, "2606px");
  // DOM dimensions can differ by a pixel after layout rounding.
  f.section.scrollHeight = f.section.clientHeight + 1;
  await Reader.prepareDocument(f.doc, profileUrl);
  f.section.scrollHeight = f.section.clientHeight + 2;
  await assert.rejects(Reader.prepareDocument(f.doc, profileUrl), /일부 내용만 가져오지/);
});

test("collapsed episode waits for finite expanded geometry after React section replacement", async () => {
  const f = expansionFixture({ expandedMaxHeight: "2606px", replaceSection: true, expansionDelay: 70 });
  const collapsedSection = f.section;
  await Reader.prepareDocument(f.doc, profileUrl);
  assert.equal(f.clicks(), 1);
  assert.notEqual(f.section, collapsedSection);
  assert.equal(f.section.style.maxHeight, "2606px");
  assert.equal(f.section.clientHeight, f.section.scrollHeight);
  await Reader.prepareDocument(f.doc, profileUrl);
  assert.equal(f.clicks(), 1);
});

test("unknown geometry keeps a finite height cap blocked without an expand control", async () => {
  for (const height of [undefined, 0, NaN]) {
    const f = expansionFixture({ geometry: false, button: false });
    f.section.clientHeight = height;
    f.section.scrollHeight = 2606;
    await assert.rejects(Reader.prepareDocument(f.doc, profileUrl), /일부 내용만 가져오지/);
    assert.equal(f.clicks(), 0);
  }
});

test("episode still overflowing after expansion is rejected whole", async () => {
  const f = expansionFixture({ expand: false });
  await assert.rejects(Reader.prepareDocument(f.doc, profileUrl), /끝까지 펼치지 못했습니다/);
  assert.equal(f.clicks(), 1);
});

class ProfileElement extends Element {
  constructor(tag, attrs = {}, children = []) { super(tag, attrs, children); this.clicks = 0; this.disabled = false; }
  get textContent() { return this.childNodes.map(child => child.nodeType === 3 ? child.nodeValue : child.textContent).join(""); }
  get previousElementSibling() {
    const elements = this.parentElement.childNodes.filter(child => child.nodeType === 1);
    return elements[elements.indexOf(this) - 1] || null;
  }
  querySelectorAll(selector) {
    const result = [];
    const match = node => selector === 'h1, h2, h3, h4, h5, h6, [role="heading"]'
      ? /^H[1-6]$/.test(node.tagName) || node.getAttribute("role") === "heading"
      : selector === "span + span" ? node.tagName === "SPAN" && node.previousElementSibling?.tagName === "SPAN"
      : selector === "button" ? node.tagName === "BUTTON"
      : node.tagName === "BUTTON" && node.getAttribute("aria-label") === /aria-label="([^"]+)"/.exec(selector)?.[1];
    const visit = node => { for (const child of node.childNodes) if (child.nodeType === 1) { if (match(child)) result.push(child); visit(child); } };
    visit(this); return result;
  }
  click() { this.clicks++; if (this.onClick) this.onClick(); else throw new Error("Profile selection and editing must not be clicked"); }
}
const pe = (tag, children = [], attrs = {}) => new ProfileElement(tag, attrs, Array.isArray(children) ? children : [children]);
function recommendedFixture({ expanded = [], count = 3 } = {}) {
  const roles = ["은거기인", "천마신교 부교주", "화산파 태상장로"];
  const cards = Array.from({ length: count }, (_, index) => {
    const description = pe("div", [pe("p", `프로필 ${index + 1}의 고유 배경`), pe("p", `프로필 ${index + 1}의 서로 다른 능력`)],
      expanded.includes(index) ? {} : { hidden: "" });
    const details = pe("button", [], { "aria-label": "Show profile details" });
    const edit = pe("button", [], { "aria-label": "Edit chat profile" }), select = pe("button", "선택");
    const viewImage = pe("button", pe("img", [], { alt: "여우니름" }), { "aria-label": "View image" });
    const name = pe("h3", "여우니름"), role = pe("p", roles[index] || `역할 ${index + 1}`);
    const root = pe("article", [pe("div", [viewImage, name, role]), description, pe("div", [details, edit, select])]);
    details.onClick = () => { if (description.hasAttribute("hidden")) delete description.attrs.hidden; else description.attrs.hidden = ""; name.tagName = "DIV"; };
    return { root, name, role, description, details, edit, select, viewImage };
  });
  const personal = pe("button", "개인 저장 프로필은 자료가 아님"), add = pe("button", "대화 프로필 추가");
  const heading = pe("h2", "프로필을 선택하세요"), body = pe("main", [heading, ...cards.map(card => card.root), add, personal]);
  const doc = { body, location: { href: "https://frame.pingpong.ai/v2/index.html#host=https://zeta-ai.io" },
    querySelectorAll: selector => body.querySelectorAll(selector), defaultView: { getComputedStyle: node => node.style } };
  return { doc, body, heading, cards, personal, add };
}

function firstSceneFixture() {
  const f = recommendedFixture();
  f.doc.defaultView.name = "zeta-scene-test";
  const skip = pe("button", "첫 장면 없이 시작");
  const scroll = pe("button", [], { "aria-label": "Scroll to latest messages" });
  f.body.append(skip); f.body.append(scroll);
  f.heading.attrs.hidden = "";
  return { ...f, skip, scroll };
}

test("long scene scrolls once then imports every card including late arrivals", async () => {
  const f = firstSceneFixture();
  f.cards[1].root.attrs.hidden = "";
  f.scroll.onClick = () => {
    setTimeout(() => {
      delete f.heading.attrs.hidden;
      setTimeout(() => { delete f.cards[1].root.attrs.hidden; }, 90);
    }, 20);
  };
  const result = await Reader.prepareRecommendedProfiles(f.doc);
  assert.equal(result.count, 3);
  assert.equal(f.scroll.clicks, 1);
  assert.equal(f.skip.clicks + f.personal.clicks + f.add.clicks, 0);
  for (const card of f.cards) {
    assert.equal(card.details.clicks, 1);
    assert.equal(card.edit.clicks + card.select.clicks, 0);
  }
});

test("ordinary chats, hidden, ambiguous and unrelated controls cannot trigger a first-scene scroll", async () => {
  for (const change of [
    f => { f.skip.attrs.hidden = ""; }, f => { f.scroll.disabled = true; },
    f => { f.doc.defaultView.name = "another-frame"; },
    f => { f.doc.location.href = "https://frame.pingpong.ai/v2/warm.html"; },
    f => { f.doc.location.href = "https://frame.pingpong.ai/v2/index.html#host=https://example.org"; },
    f => { f.scroll.attrs["data-key"] = "message-test"; },
    f => f.body.append(pe("button", [], { "aria-label": "Scroll to latest messages" }))
  ]) {
    const f = firstSceneFixture(); change(f);
    assert.equal(await Reader.prepareRecommendedProfiles(f.doc), null);
    assert.equal(f.scroll.clicks + f.skip.clicks, 0);
  }
});

test("a room change or lock before the chooser appears cancels the import", async () => {
  for (const moved of [true, false]) {
    const f = firstSceneFixture();
    let live = true;
    f.scroll.onClick = () => { if (moved) f.doc.location.href += "&other=1"; else live = false; };
    await assert.rejects(Reader.prepareRecommendedProfiles(f.doc, { isCurrent: () => live }), /취소/);
    assert.deepEqual(f.cards.map(card => card.details.clicks), [0, 0, 0]);
  }
});

test("every recommended profile is expanded once and retained separately even when names are identical", async () => {
  const f = recommendedFixture({ expanded: [1] });
  assert.throws(() => Reader.readRecommendedProfiles(f.doc), /접힌 추천 대화 프로필/);
  const result = await Reader.prepareRecommendedProfiles(f.doc);
  assert.equal(result.count, 3);
  for (let index = 0; index < 3; index++) {
    assert.ok(result.text.includes(`[추천 대화 프로필 ${index + 1}]\n이름: 여우니름`));
    assert.ok(result.text.includes(f.cards[index].role.textContent));
    assert.ok(result.text.includes(`프로필 ${index + 1}의 고유 배경`));
    assert.equal(f.cards[index].details.clicks, index === 1 ? 0 : 1);
    for (const control of [f.cards[index].edit, f.cards[index].select, f.cards[index].viewImage]) assert.equal(control.clicks, 0);
  }
  assert.equal(result.text.includes("개인 저장 프로필"), false);
  assert.equal(result.text.includes("선택"), false);
  assert.equal(f.personal.clicks, 0); assert.equal(f.add.clicks, 0);
  assert.deepEqual(await Reader.prepareRecommendedProfiles(f.doc), result);
  assert.deepEqual(f.cards.map(card => card.details.clicks), [1, 0, 1]);
});

test("profile collectors ignore other screens and reject ambiguous cards without partial output", async () => {
  const f = recommendedFixture();
  f.heading.childNodes[0].nodeValue = "대화 프로필 편집";
  assert.equal(Reader.readRecommendedProfiles(f.doc), null);
  assert.equal(await Reader.prepareRecommendedProfiles(f.doc), null);
  assert.deepEqual(f.cards.map(card => card.details.clicks), [0, 0, 0]);
  const empty = recommendedFixture({ count: 0 });
  assert.equal(await Reader.prepareRecommendedProfiles(empty.doc), null);
  const ambiguous = recommendedFixture();
  ambiguous.cards[1].edit.attrs["aria-label"] = "다른 편집";
  await assert.rejects(Reader.prepareRecommendedProfiles(ambiguous.doc), /카드 경계/);
  assert.deepEqual(ambiguous.cards.map(card => card.details.clicks), [0, 0, 0]);
});

test("profile source changes, disabled details and a failed expansion cannot produce partial imported profiles", async () => {
  const moved = recommendedFixture();
  moved.cards[0].details.onClick = () => { moved.doc.location.href += "&room=another"; };
  await assert.rejects(Reader.prepareRecommendedProfiles(moved.doc), /화면이나 목록/);
  assert.deepEqual(moved.cards.map(card => card.details.clicks), [1, 0, 0]);
  const replaced = recommendedFixture();
  replaced.cards[0].details.onClick = () => { replaced.cards[1].role.childNodes[0].nodeValue = "다른 역할"; };
  await assert.rejects(Reader.prepareRecommendedProfiles(replaced.doc), /화면이나 목록/);
  const disabled = recommendedFixture(); disabled.cards[0].details.disabled = true;
  await assert.rejects(Reader.prepareRecommendedProfiles(disabled.doc), /상세 내용을 펼치지/);
  assert.equal(disabled.cards[0].details.clicks, 0);
  const failed = recommendedFixture(); failed.cards[0].details.onClick = () => {};
  await assert.rejects(Reader.prepareRecommendedProfiles(failed.doc), /끝까지 확인하지/);
  assert.deepEqual(failed.cards.map(card => card.details.clicks), [1, 0, 0]);
});

test("all recommendation source text is bounded as a whole and never silently drops excess profiles", async () => {
  const f = recommendedFixture({ count: 6, expanded: [0, 1, 2, 3, 4, 5] });
  const result = Reader.readRecommendedProfiles(f.doc);
  assert.equal(result.count, 6); assert.ok(result.text.includes("[추천 대화 프로필 6]"));
  f.cards[5].description.append(pe("p", "긴".repeat(40000)));
  assert.throws(() => Reader.readRecommendedProfiles(f.doc), /40,000자/);
  assert.equal(f.cards[5].description.textContent.includes("긴".repeat(40000)), true);
  const hidden = recommendedFixture({ expanded: [0, 1, 2] });
  hidden.cards[0].description.append(pe("p", "숨은 입력값", { hidden: "" }));
  hidden.cards[0].description.append(pe("textarea", "수정 중인 개인 설정"));
  const visible = Reader.readRecommendedProfiles(hidden.doc).text;
  assert.equal(visible.includes("숨은 입력값"), false); assert.equal(visible.includes("수정 중인 개인 설정"), false);
});

test("a cancelled parent read never expands another recommendation card", async () => {
  const f = recommendedFixture(); let current = true;
  const expand = f.cards[0].details.onClick;
  f.cards[0].details.onClick = () => { expand(); current = false; };
  await assert.rejects(Reader.prepareRecommendedProfiles(f.doc, { isCurrent: () => current }), /화면이나 목록/);
  assert.deepEqual(f.cards.map(card => card.details.clicks), [1, 0, 0]);
});

test("fixed chooser cards remain readable below zero-height and chat-log shells", async () => {
  const f = recommendedFixture();
  f.body.attrs.role = "log";
  f.body.getClientRects = () => [{ width: 500, height: 0 }];
  const result = await Reader.prepareRecommendedProfiles(f.doc);
  assert.equal(result.count, 3); assert.ok(result.text.includes("화산파 태상장로"));
  f.cards[0].root.attrs["data-key"] = "message-unrelated-content";
  assert.equal(Reader.readRecommendedProfiles(f.doc).count, 2, "actual chat message rows remain excluded");
});

test("profile controls use their accessible title or SVG title as well as aria-label", async () => {
  const f = recommendedFixture();
  for (const card of f.cards) {
    delete card.details.attrs["aria-label"];
    card.details.attrs.title = "Show profile details";
    delete card.edit.attrs["aria-label"];
    card.edit.append(pe("svg", pe("title", "Edit chat profile")));
  }
  const result = await Reader.prepareRecommendedProfiles(f.doc);
  assert.equal(result.count, 3);
  assert.deepEqual(f.cards.map(card => card.details.clicks), [1, 1, 1]);
  assert.deepEqual(f.cards.map(card => card.edit.clicks), [0, 0, 0]);
  assert.equal(result.text.includes("Edit chat profile"), false);
});

test("description-free cards use only verified expanded name and role, retaining other cards in full", async () => {
  const f = recommendedFixture({ count: 2 });
  const short = f.cards[0];
  short.name.tagName = "H4";
  short.details.onClick = () => {
    const header = pe("div", [pe("span", short.name.textContent), pe("span", short.role.textContent)],
      { style: { display: "flex", flexDirection: "column" } });
    header.parentElement = short.root;
    short.root.childNodes[0] = header;
  };
  const result = await Reader.prepareRecommendedProfiles(f.doc);
  assert.equal(result.count, 2);
  assert.equal(result.text.split("\n\n")[0], "[추천 대화 프로필 1]\n이름: 여우니름\n기본 역할: 은거기인");
  assert.ok(result.text.includes("설명:\n프로필 2의 고유 배경\n프로필 2의 서로 다른 능력"));
  assert.deepEqual(await Reader.prepareRecommendedProfiles(f.doc), result);
  assert.deepEqual(f.cards.map(card => card.details.clicks), [1, 1]);
  short.details.attrs["aria-expanded"] = "false";
  assert.throws(() => Reader.readRecommendedProfiles(f.doc), /접힌 추천 대화 프로필/);
  delete short.details.attrs["aria-expanded"];
  short.root.childNodes[0].append(short.viewImage);
  assert.throws(() => Reader.readRecommendedProfiles(f.doc), /접힌 추천 대화 프로필/);
});

test("an explicit expanded state permits a short profile while two lines alone do not", async () => {
  const f = recommendedFixture({ count: 1 });
  const short = f.cards[0];
  short.root.childNodes[0].childNodes.shift();
  short.name.tagName = "DIV";
  assert.throws(() => Reader.readRecommendedProfiles(f.doc), /접힌 추천 대화 프로필/);
  short.details.attrs["aria-expanded"] = "true";
  assert.deepEqual(await Reader.prepareRecommendedProfiles(f.doc),
    { count: 1, text: "[추천 대화 프로필 1]\n이름: 여우니름\n기본 역할: 은거기인" });
  assert.equal(short.details.clicks, 0);
});

test("observed expansion from a heading to adjacent flex-column spans keeps each name and role separate", async () => {
  const f = recommendedFixture();
  f.body.attrs.role = "log";
  f.body.attrs["aria-label"] = "Chat messages";
  for (const card of f.cards) {
    card.details.onClick = () => {
      delete card.description.attrs.hidden;
      const header = pe("div", [pe("span", "여우니름"), pe("span", card.role.textContent)],
        { class: "relative flex flex-col items-center gap-1 pt-3", style: { display: "flex", flexDirection: "column" } });
      header.parentElement = card.root;
      card.root.childNodes[0] = header;
    };
  }
  const result = await Reader.prepareRecommendedProfiles(f.doc);
  assert.equal(result.count, 3);
  for (const card of f.cards) {
    assert.ok(result.text.includes(`이름: 여우니름\n기본 역할: ${card.role.textContent}\n설명:`));
    assert.equal(card.details.clicks, 1);
  }
  assert.deepEqual(await Reader.prepareRecommendedProfiles(f.doc), result);
  assert.deepEqual(f.cards.map(card => card.details.clicks), [1, 1, 1]);
});
