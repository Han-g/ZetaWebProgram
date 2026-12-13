"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Prompts = require("../extension/src/character-prompt-core.js");
const Loader = require("../extension/src/profile-image-loader.js");
const html = fs.readFileSync(path.join(__dirname, "../extension/options.html"), "utf8");
const script = fs.readFileSync(path.join(__dirname, "../extension/options.js"), "utf8");
const clone = value => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/amkAAAAASUVORK5CYII=";

// A small DOM harness exercises the real controller, not a duplicate implementation.
class Element {
  constructor(id = "") {
    this.id = id; this.value = ""; this.textContent = ""; this.type = "text";
    this.disabled = false; this.hidden = false; this.children = []; this.attributes = {};
    this.listeners = {}; this.classes = new Set();
    this.classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) };
  }
  addEventListener(type, callback) { (this.listeners[type] ??= []).push(callback); }
  replaceChildren(...values) { this.children = values; }
  append(...values) { this.children.push(...values); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; delete this[name]; }
  focus() { this.focused = true; }
}

function setup(overrides = {}) {
  const elements = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element(id)]));
  for (const [, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)) elements[id].hidden = true;
  const state = {
    gesture: false, networkRequests: [], objectUrls: [], revokedUrls: [], pageListeners: {},
    profileReads: [], clipboardWrites: [], textWrites: [], contactPreparations: [], thumbnailGalleries: []
  };
  const context = {
    ZetaCharacterPromptCore: Prompts,
    navigator: { clipboard: { writeText(value) {
      state.textWrites.push({ value, gesture: state.gesture });
      return overrides.writeText?.(value);
    } } },
    ZetaProfileImageThumbnails: overrides.missingThumbnails ? undefined : {
      createGallery: ({ container }) => {
        const gallery = { container, entries: [], disposed: false,
          attach(meta, refs) { this.entries.push({ meta: clone(meta), ...refs }); },
          dispose() { this.disposed = true; }
        };
        state.thumbnailGalleries.push(gallery);
        return gallery;
      }
    },
    ZetaProfileImageClipboard: {
      MAX_CONTACT_IMAGES: 9,
      preparePng: image => overrides.preparePng ? overrides.preparePng(image) : Promise.resolve(new Blob([Buffer.from(image.dataBase64, "base64")], { type: "image/png" })),
      prepareContactSheet: images => {
        state.contactPreparations.push(clone(images));
        return overrides.prepareContactSheet ? overrides.prepareContactSheet(images, state) : Promise.resolve({
          blob: new Blob(["contact sheet"], { type: "image/png" }), width: 1584, height: 1640, count: images.length
        });
      },
      writePng: blob => {
        state.clipboardWrites.push({ blob, gesture: state.gesture });
        return overrides.writePng ? overrides.writePng(blob) : Promise.resolve();
      },
      safeError: () => ({ message: "이미지를 복사하지 못했습니다. 다시 눌러 주세요." })
    },
    ZetaProfileImageLoader: overrides.missingProfileLoader ? undefined : {
      ...Loader,
      load: (meta, options) => {
        state.profileReads.push({ meta: clone(meta), signal: options.signal });
        return overrides.loadProfile ? overrides.loadProfile(meta, options, state)
          : Promise.resolve({ mimeType: "image/png", dataBase64: pngBase64, name: meta.label, sourceUrl: meta.sourceUrl });
      },
      safeError: () => ({ code: "NETWORK", message: "프로필 이미지를 불러오지 못했습니다." })
    },
    Blob, Uint8Array, AbortController,
    URL: { createObjectURL: blob => { const url = `blob:test-${state.objectUrls.length + 1}`; state.objectUrls.push({ url, blob }); return url; },
      revokeObjectURL: url => state.revokedUrls.push(url) },
    addEventListener: (type, callback) => { (state.pageListeners[type] ??= []).push(callback); }, document: {
    getElementById: id => elements[id], createElement: tagName => Object.assign(new Element(), { tagName: tagName.toUpperCase() })
  }, fetch(url) { state.networkRequests.push(url); throw new Error("Unexpected network access"); } };
  vm.runInNewContext(script, context, { filename: "options.js" });
  function fire(id, type, value) {
    if (value !== undefined) elements[id].value = value;
    state.gesture = true;
    try { for (const callback of elements[id].listeners[type] || []) callback({ preventDefault() {} }); }
    finally { state.gesture = false; }
  }
  function chooseContact(index, checked = true) {
    const input = contactInput(index);
    input.checked = checked;
    state.gesture = true;
    try { for (const callback of input.listeners.change || []) callback({ preventDefault() {} }); }
    finally { state.gesture = false; }
    return input;
  }
  function contactInput(index) {
    const find = element => element.type === "checkbox" ? element : element.children.map(find).find(Boolean);
    return find(elements["profile-contact-choices"].children[index]);
  }
  return { elements, state, fire, chooseContact, contactInput,
    importProfileImages: (images, defaultUrl, options) => context.ZetaImageReferenceUI.importProfileImages(images, defaultUrl, options) };
}

test("image panel loads locally with no key, endpoint, provider or generation controls", () => {
  const h = setup();
  assert.equal(h.elements["copy-edited-prompt"].disabled, true);
  for (const id of ["api-key", "provider", "model", "operation", "grant-permission", "verify-key",
    "generate-image", "cancel-request", "reference-file", "reference-preview", "download-image"]) {
    assert.equal(h.elements[id], undefined, id);
  }
  assert.doesNotMatch(script, /chrome\.|\bfetch\(|https?:\/\//);
  assert.equal(h.state.networkRequests.length, 0);
});

test("edited prompt copies exactly, including whitespace above 15,000 characters, and resets its warning", async () => {
  const h = setup(), el = h.elements;
  const full = "  " + "설".repeat(15000) + "\n";
  h.fire("image-prompt", "input", full);
  assert.match(el["prompt-count"].textContent, /15,003.*3자 초과/);
  assert.equal(el["prompt-count"].classes.has("error"), true);
  assert.equal(el["copy-edited-prompt"].disabled, false);
  assert.equal(h.state.textWrites.length, 0);
  h.fire("copy-edited-prompt", "click"); await settle();
  assert.deepEqual(h.state.textWrites, [{ value: full, gesture: true }]);
  assert.match(el["edited-prompt-status"].textContent, /복사했습니다/);
  h.fire("image-prompt", "input", "나".repeat(15000));
  assert.equal(el["prompt-count"].classes.has("error"), false);
  assert.equal(el["edited-prompt-status"].textContent, "");
  h.fire("image-prompt", "input", "  ");
  assert.equal(el["copy-edited-prompt"].disabled, true);
  h.fire("copy-edited-prompt", "click");
  assert.equal(h.state.textWrites.length, 1);
  assert.equal(h.state.networkRequests.length, 0);
});

test("manual copy leaves edits intact, ignores duplicate clicks and hides outdated success or raw errors", async () => {
  const pending = deferred();
  const h = setup({ writeText: text => {
    if (text === "first") return pending.promise;
    throw new Error("private-sentinel");
  } });
  h.fire("image-prompt", "input", "first");
  h.fire("copy-edited-prompt", "click");
  h.fire("copy-edited-prompt", "click");
  h.fire("image-prompt", "input", "new version");
  pending.resolve(); await settle();
  assert.equal(h.state.textWrites.length, 1);
  assert.equal(h.elements["edited-prompt-status"].textContent, "");
  h.fire("copy-edited-prompt", "click"); await settle();
  assert.equal(h.elements["image-prompt"].value, "new version");
  assert.equal(h.elements["copy-edited-prompt"].disabled, false);
  assert.match(h.elements["edited-prompt-status"].textContent, /직접 선택/);
  assert.doesNotMatch(h.elements["edited-prompt-status"].textContent, /private-sentinel/);
});

test("closing a preview releases it independently, and a plot switch resets the edited prompt and gallery", async () => {
  const h = setup(), el = h.elements;
  h.fire("image-prompt", "input", "기존 요청문");
  h.importProfileImages([profileMeta()]); await settle();
  const oldUrl = el["profile-image-preview"].src;
  h.fire("clear-profile-image", "click");
  assert.equal(h.state.revokedUrls.includes(oldUrl), true);
  assert.equal(el["copy-profile-image"].disabled, true);
  assert.equal(el["profile-image-preview-wrap"].hidden, true);
  assert.equal(el["image-prompt"].value, "기존 요청문");
  h.fire("use-profile-image", "click"); await settle();
  assert.equal(el["copy-profile-image"].disabled, false);
  h.importProfileImages([], undefined, { newPlot: true });
  assert.equal(el["profile-image-card"].hidden, true);
  assert.equal(el["image-prompt"].value, "");
  assert.match(el["prompt-count"].textContent, /^0 /);
  assert.equal(el["copy-edited-prompt"].disabled, true);
});

const profileMeta = (name = "luna", source = "fantasy-world") => ({ label: `${name} · 사진 1`,
  url: `https://image.zeta-ai.io/profile-image/${name}.webp`, sourceUrl: `https://zeta-ai.io/ko/plots/${source}/profile` });
const anotherPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";

test("cached photo list leaves full-size preview opt-in while thumbnails are managed separately", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta()], undefined, { load: false }); await settle();
  assert.equal(h.elements["profile-image-card"].hidden, false);
  assert.equal(h.state.profileReads.length, 0);
  assert.equal(h.state.clipboardWrites.length, 0);
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  h.fire("use-profile-image", "click"); await settle();
  assert.equal(h.state.profileReads.length, 1);
  assert.equal(h.elements["copy-profile-image"].disabled, false);
  assert.equal(h.state.networkRequests.length, 0);
});

test("profile copy writes actual PNG during the click without a network request", async () => {
  const h = setup(); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, false);
  assert.equal(h.state.clipboardWrites.length, 0);
  h.fire("copy-profile-image", "click"); await settle();
  assert.equal(h.state.clipboardWrites.length, 1);
  assert.equal(h.state.clipboardWrites[0].gesture, true);
  assert.equal(h.state.clipboardWrites[0].blob.type, "image/png");
  assert.deepEqual(Buffer.from(await h.state.clipboardWrites[0].blob.arrayBuffer()), Buffer.from(pngBase64, "base64"));
  assert.equal(h.state.networkRequests.length, 0);
  assert.match(h.elements["profile-copy-status"].textContent, /복사했습니다/);
});

test("late PNG preparation cannot copy a previous selection and duplicate copy clicks are ignored", async () => {
  const first = deferred(), write = deferred(); let preparations = 0;
  const second = new Blob(["second"], { type: "image/png" });
  const h = setup({ preparePng: () => ++preparations === 1 ? first.promise : Promise.resolve(second), writePng: () => write.promise });
  await settle(); h.importProfileImages([profileMeta("first"), profileMeta("second")]); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.fire("profile-image-choice", "change", "1"); await settle();
  first.resolve(new Blob(["old"], { type: "image/png" })); await settle();
  h.fire("copy-profile-image", "click"); h.fire("copy-profile-image", "click");
  assert.equal(h.state.clipboardWrites.length, 1);
  assert.equal(h.state.clipboardWrites[0].blob, second);
  assert.equal(h.elements["profile-image-choice"].disabled, true);
  write.resolve(); await settle();
  assert.match(h.elements["profile-copy-status"].textContent, /second/);
  h.importProfileImages([]); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.fire("copy-profile-image", "click");
  assert.equal(h.state.clipboardWrites.length, 1);
});

test("copy errors allow retry without changing the image or exposing exception text", async () => {
  let attempts = 0;
  const h = setup({ writePng: async () => { if (++attempts === 1) throw new Error("private-sentinel"); } });
  await settle(); h.importProfileImages([profileMeta()]); await settle();
  const preview = h.elements["profile-image-preview"].src;
  h.fire("copy-profile-image", "click"); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, false);
  assert.match(h.elements["profile-copy-status"].textContent, /다시 눌러/);
  assert.ok(!h.elements["profile-copy-status"].textContent.includes("private-sentinel"));
  assert.equal(h.elements["profile-image-preview"].src, preview);
  h.fire("copy-profile-image", "click"); await settle();
  assert.match(h.elements["profile-copy-status"].textContent, /복사했습니다/);
});

test("page close discards pending PNG conversion without writing the clipboard", async () => {
  const conversion = deferred(), h = setup({ preparePng: () => conversion.promise });
  await settle(); h.importProfileImages([profileMeta()]); await settle();
  for (const listener of h.state.pageListeners.pagehide) listener();
  conversion.resolve(new Blob(["late"], { type: "image/png" })); await settle();
  h.fire("copy-profile-image", "click");
  assert.equal(h.state.clipboardWrites.length, 0);
});

test("full-size profile preview loads only the selected image and late results cannot replace a newer selection", async () => {
  const first = deferred();
  const h = setup({ loadProfile: meta => meta.url.includes("luna") ? first.promise
    : Promise.resolve({ mimeType: "image/png", dataBase64: anotherPng }) });
  await settle();
  h.importProfileImages([profileMeta("luna"), profileMeta("silvara")]); await settle();
  assert.equal(h.state.profileReads.length, 1);
  assert.equal(h.elements["profile-image-choice"].children.length, 2);
  h.fire("profile-image-choice", "change", "1"); await settle();
  assert.equal(h.state.profileReads[0].signal.aborted, true);
  assert.equal(h.state.profileReads.length, 2);
  first.resolve({ mimeType: "image/png", dataBase64: pngBase64 }); await settle();
  h.fire("copy-profile-image", "click"); await settle();
  assert.deepEqual(Buffer.from(await h.state.clipboardWrites[0].blob.arrayBuffer()), Buffer.from(anotherPng, "base64"));
  assert.match(h.elements["profile-image-status"].textContent, /silvara/);
});

test("changing the selected profile clears the old preview before the replacement finishes", async () => {
  const next = deferred(); let read = 0;
  const h = setup({ loadProfile: () => ++read === 1 ? Promise.resolve({ mimeType: "image/png", dataBase64: pngBase64 }) : next.promise });
  await settle();
  h.importProfileImages([profileMeta()]); await settle();
  const oldUrl = h.elements["profile-image-preview"].src;
  h.importProfileImages([profileMeta("other", "another-world")]); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  assert.equal(h.state.revokedUrls.includes(oldUrl), true);
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.fire("copy-profile-image", "click"); await settle();
  assert.equal(h.state.clipboardWrites.length, 0);
  assert.equal(h.state.networkRequests.length, 0);
  next.resolve({ mimeType: "image/png", dataBase64: anotherPng }); await settle();
  h.fire("copy-profile-image", "click"); await settle();
  assert.deepEqual(Buffer.from(await h.state.clipboardWrites[0].blob.arrayBuffer()), Buffer.from(anotherPng, "base64"));
});

test("profile load errors block copying until a successful retry", async () => {
  let reads = 0;
  const h = setup({ loadProfile: async () => {
    if (++reads === 1) throw new Error("private-url-sentinel");
    return { mimeType: "image/png", dataBase64: pngBase64 };
  } });
  await settle();
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  assert.match(h.elements["profile-image-status"].textContent, /불러오지 못했습니다/);
  assert.ok(!h.elements["profile-image-status"].textContent.includes("private-url-sentinel"));
  h.fire("use-profile-image", "click"); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, false);
  assert.equal(h.state.networkRequests.length, 0);
});

test("page close aborts a pending image read and ignores its late result", async () => {
  const pending = deferred();
  const h = setup({ loadProfile: () => pending.promise }); await settle();
  h.importProfileImages([profileMeta()]);
  for (const callback of h.state.pageListeners.pagehide || []) callback();
  assert.equal(h.state.profileReads[0].signal.aborted, true);
  pending.resolve({ mimeType: "image/png", dataBase64: pngBase64 }); await settle();
  assert.equal(h.state.objectUrls.length, 0);
});

test("contact sheet uses source order and reuses the current loaded image without changing the selected preview", async () => {
  const h = setup(), { elements: el, state, fire, chooseContact } = h;
  await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second"), profileMeta("third")]); await settle();
  const singlePreview = el["profile-image-preview"].src;
  chooseContact(2); chooseContact(0); chooseContact(1);
  assert.equal(el["profile-contact-count"].textContent, "선택 3 / 9장");
  assert.equal(el["copy-profile-contact"].disabled, true);
  assert.equal(state.profileReads.length, 1, "checking boxes alone never loads additional full-size previews");
  fire("prepare-profile-contact", "click"); await settle();
  assert.deepEqual(state.profileReads.map(read => read.meta.label), ["first · 사진 1", "second · 사진 1", "third · 사진 1"]);
  assert.equal(state.contactPreparations.length, 1);
  assert.equal(state.contactPreparations[0].length, 3);
  assert.equal(state.contactPreparations[0][0].dataBase64, pngBase64);
  assert.deepEqual(state.contactPreparations[0].slice(1).map(image => image.name), ["second · 사진 1", "third · 사진 1"]);
  assert.equal(el["profile-contact-preview-wrap"].hidden, false);
  assert.match(el["profile-contact-status"].textContent, /3장.*1584 × 1640/);
  assert.equal(state.clipboardWrites.length, 0, "preparation does not write the clipboard");
  assert.equal(el["profile-image-preview"].src, singlePreview); assert.equal(el["profile-image-choice"].value, "0");
  fire("copy-profile-contact", "click");
  assert.equal(state.clipboardWrites.length, 1); assert.equal(state.clipboardWrites[0].gesture, true);
  assert.equal(state.clipboardWrites[0].blob, state.objectUrls.find(item => item.url === el["profile-contact-preview"].src).blob);
  await settle();
  assert.match(el["profile-contact-status"].textContent, /3장을 모은 이미지 1장을 복사했습니다/);
  assert.equal(state.networkRequests.length, 0);
});

test("contact preparation from cached metadata leaves the single-photo preview closed", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
  h.chooseContact(1); h.chooseContact(0);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.profileReads.length, 2);
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  assert.equal(h.state.networkRequests.length, 0);
});

test("changing contact selection releases the old preview and disables copying until rebuilt", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
  h.chooseContact(0); h.chooseContact(1); h.fire("prepare-profile-contact", "click"); await settle();
  const oldPreview = h.elements["profile-contact-preview"].src;
  h.chooseContact(0, false);
  assert.equal(h.elements["profile-contact-preview-wrap"].hidden, true);
  assert.equal(h.state.revokedUrls.includes(oldPreview), true);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  h.fire("copy-profile-contact", "click"); assert.equal(h.state.clipboardWrites.length, 0);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.contactPreparations[1].length, 1);
  assert.equal(h.state.contactPreparations[1][0].name, "second · 사진 1");
});

test("changing contact selection aborts downloads and ignores late reads and conversions", async () => {
  for (const phase of ["download", "conversion"]) {
    const late = deferred();
    const h = setup(phase === "download" ? { loadProfile: () => late.promise } : { prepareContactSheet: () => late.promise });
    await settle(); h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
    h.chooseContact(0); h.fire("prepare-profile-contact", "click"); await settle();
    const signal = h.state.profileReads[0].signal;
    h.chooseContact(1);
    assert.equal(signal.aborted, true);
    late.resolve(phase === "download" ? { mimeType: "image/png", dataBase64: pngBase64 }
      : { blob: new Blob(["late sheet"], { type: "image/png" }), width: 800, height: 828, count: 1 });
    await settle();
    assert.equal(h.state.objectUrls.length, 0);
    assert.equal(h.elements["profile-contact-preview-wrap"].hidden, true);
    assert.equal(h.elements["copy-profile-contact"].disabled, true);
    assert.equal(h.elements["prepare-profile-contact"].disabled, false);
    h.fire("copy-profile-contact", "click"); assert.equal(h.state.clipboardWrites.length, 0);
  }
});

test("contact image failure never produces an incomplete sheet and can be retried", async () => {
  let failed = false;
  const h = setup({ loadProfile: async meta => {
    if (meta.url.includes("second") && !failed) { failed = true; throw new Error("private image source"); }
    return { mimeType: "image/png", dataBase64: pngBase64, name: meta.label };
  } });
  await settle(); h.importProfileImages([profileMeta("first"), profileMeta("second"), profileMeta("third")], undefined, { load: false });
  h.chooseContact(0); h.chooseContact(1); h.chooseContact(2);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.profileReads.length, 2); assert.equal(h.state.contactPreparations.length, 0);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  assert.match(h.elements["profile-contact-status"].textContent, /second.*일부 사진을 제외한 합성본은 만들지 않았습니다/);
  assert.doesNotMatch(h.elements["profile-contact-status"].textContent, /private/);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.contactPreparations.length, 1); assert.equal(h.state.contactPreparations[0].length, 3);
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
});

test("contact conversion failure allows a full retry without exposing decoder details", async () => {
  let attempts = 0;
  const h = setup({ prepareContactSheet: async images => {
    if (++attempts === 1) throw new Error("private decoder detail");
    return { blob: new Blob(["sheet"], { type: "image/png" }), width: 800, height: 828, count: images.length };
  } });
  await settle(); h.importProfileImages([profileMeta()], undefined, { load: false }); h.chooseContact(0);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.elements["prepare-profile-contact"].disabled, false);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  assert.doesNotMatch(h.elements["profile-contact-status"].textContent, /private/);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false); assert.equal(attempts, 2);
});

test("contact choices exclude duplicate URLs and enforce a nine-image selection limit", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("same"), profileMeta("same"), ...Array.from({ length: 9 }, (_, index) => profileMeta(`photo-${index}`))], undefined, { load: false });
  const choices = h.elements["profile-contact-choices"].children;
  assert.equal(choices.length, 10);
  for (let index = 0; index < 9; index++) h.chooseContact(index);
  assert.equal(h.contactInput(9).disabled, true);
  assert.equal(h.chooseContact(9).checked, false, "even dispatched changes cannot exceed the cap");
  assert.equal(h.elements["profile-contact-count"].textContent, "선택 9 / 9장");
  assert.match(h.elements["profile-contact-status"].textContent, /최대 9장/);
  h.chooseContact(0, false);
  assert.equal(h.contactInput(9).disabled, false);
  h.chooseContact(9); h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.contactPreparations[0].length, 9);
});

test("page close cancels pending contact reads and conversions and releases a completed preview", async () => {
  for (const phase of ["download", "conversion", "completed"]) {
    const late = deferred();
    const h = setup(phase === "download" ? { loadProfile: () => late.promise } : phase === "conversion" ? { prepareContactSheet: () => late.promise } : {});
    await settle(); h.importProfileImages([profileMeta()], undefined, { load: false }); h.chooseContact(0);
    h.fire("prepare-profile-contact", "click"); await settle();
    const preview = h.elements["profile-contact-preview"].src, urlsBefore = h.state.objectUrls.length;
    for (const listener of h.state.pageListeners.pagehide) listener();
    if (phase !== "completed") assert.equal(h.state.profileReads[0].signal.aborted, true);
    if (preview) assert.equal(h.state.revokedUrls.includes(preview), true);
    late.resolve(phase === "download" ? { mimeType: "image/png", dataBase64: pngBase64 }
      : { blob: new Blob(["late sheet"], { type: "image/png" }), width: 800, height: 828, count: 1 });
    await settle();
    assert.equal(h.state.objectUrls.length, urlsBefore);
    assert.equal(h.elements["profile-contact-preview-wrap"].hidden, true);
    h.fire("copy-profile-contact", "click"); assert.equal(h.state.clipboardWrites.length, 0);
  }
});

test("contact copy permission failure can retry while duplicate clicks and selection changes are blocked", async () => {
  const pending = deferred(); let attempts = 0;
  const h = setup({ writePng: () => ++attempts === 1 ? Promise.reject(Object.assign(new Error("private denied"), { name: "NotAllowedError" })) : pending.promise });
  await settle(); h.importProfileImages([profileMeta()], undefined, { load: false }); h.chooseContact(0);
  h.fire("prepare-profile-contact", "click"); await settle();
  const preview = h.elements["profile-contact-preview"].src;
  h.fire("copy-profile-contact", "click"); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  assert.match(h.elements["profile-contact-status"].textContent, /다시 눌러/);
  assert.doesNotMatch(h.elements["profile-contact-status"].textContent, /private/);
  h.fire("copy-profile-contact", "click"); h.fire("copy-profile-contact", "click");
  assert.equal(h.state.clipboardWrites.length, 2); assert.equal(h.state.clipboardWrites[1].gesture, true);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  assert.equal(h.chooseContact(0, false).checked, true);
  assert.equal(h.elements["profile-contact-preview"].src, preview);
  pending.resolve(); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  assert.match(h.elements["profile-contact-status"].textContent, /복사했습니다/);
});

test("each contact checkbox contains its own named image preview and a separate retry action", async () => {
  const h = setup(); await settle();
  const metas = [profileMeta("portrait"), profileMeta("landscape")];
  h.importProfileImages(metas, undefined, { load: false });
  const gallery = h.state.thumbnailGalleries[0];
  assert.equal(gallery.container, h.elements["profile-contact-choices"]);
  assert.equal(gallery.entries.length, 2);
  gallery.entries.forEach((entry, index) => {
    assert.deepEqual(entry.meta, metas[index]);
    const label = entry.card.children[0], input = h.contactInput(index);
    assert.equal(entry.card.tagName, "ARTICLE");
    assert.equal(label.tagName, "LABEL");
    assert.equal(label.children.includes(input), true);
    assert.equal(input.attributes["aria-label"], `${index + 1}. ${metas[index].label}`);
    assert.equal(entry.image.alt, `${metas[index].label} 미리보기`);
    assert.equal(entry.image.hidden, true);
    assert.equal(label.children[1].children.includes(entry.image), true);
    assert.equal(label.children[1].children.includes(entry.status), true);
    assert.equal(entry.retry.type, "button");
    assert.equal(entry.retry.hidden, true);
    assert.match(entry.retry.attributes["aria-label"], /미리보기 다시 불러오기/);
    assert.equal(entry.card.children.includes(entry.retry), true);
    assert.equal(label.children.includes(entry.retry), false, "retry must not toggle the wrapping checkbox label");
  });
  assert.equal(h.state.profileReads.length, 0, "full-size preview stays opt-in on cached imports");
  assert.equal(h.state.networkRequests.length, 0);
  assert.match(h.elements["profile-image-status"].textContent, /작은 사진/);
});

test("thumbnail completion and failure leave selection and combined result unchanged", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
  h.chooseContact(0); h.chooseContact(1);
  h.fire("prepare-profile-contact", "click"); await settle();
  const preview = h.elements["profile-contact-preview"].src;
  const [first, second] = h.state.thumbnailGalleries[0].entries;
  first.image.src = "blob:thumbnail-only"; first.image.hidden = false; first.status.textContent = "";
  second.status.textContent = "사진을 불러오지 못했습니다."; second.retry.hidden = false;
  assert.equal(h.contactInput(0).checked, true); assert.equal(h.contactInput(1).checked, true);
  assert.equal(first.card.classes.has("selected"), true); assert.equal(second.card.classes.has("selected"), true);
  assert.equal(h.elements["profile-contact-count"].textContent, "선택 2 / 9장");
  assert.equal(h.elements["profile-contact-preview"].src, preview);
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.chooseContact(0, false);
  assert.equal(first.card.classes.has("selected"), false);
  assert.equal(second.card.classes.has("selected"), true);
  assert.equal(h.state.networkRequests.length, 0);
});

test("replacing or closing the profile list disposes its thumbnail gallery", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first")], undefined, { load: false });
  const first = h.state.thumbnailGalleries[0];
  h.chooseContact(0);
  h.importProfileImages([profileMeta("second")], undefined, { load: false });
  const second = h.state.thumbnailGalleries[1];
  assert.equal(first.disposed, true); assert.equal(second.disposed, false);
  assert.equal(second.entries.length, 1); assert.equal(second.entries[0].meta.label, "second · 사진 1");
  assert.equal(h.contactInput(0).checked, false);
  assert.equal(h.elements["profile-contact-count"].textContent, "선택 0 / 9장");
  for (const callback of h.state.pageListeners.pagehide) callback();
  assert.equal(second.disposed, true);
  assert.equal(h.state.networkRequests.length, 0);
});

test("missing thumbnail module reports a fallback while checkbox selection and copying remain usable", async () => {
  const h = setup({ missingThumbnails: true }); await settle();
  h.importProfileImages([profileMeta()], undefined, { load: false });
  const card = h.elements["profile-contact-choices"].children[0];
  const thumbStatus = card.children[0].children[1].children[1];
  assert.match(thumbStatus.textContent, /미리보기를 사용할 수 없습니다/);
  h.chooseContact(0); h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  h.fire("copy-profile-contact", "click"); await settle();
  assert.equal(h.state.clipboardWrites.length, 1);
  assert.equal(h.state.networkRequests.length, 0);
});
