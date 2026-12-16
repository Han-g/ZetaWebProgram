/* Opens a uniquely identified chat-profile editor and fills its draft. Never saves/selects or sends a message. */
(function (root, factory) {
  const commonJS = typeof module === "object" && module.exports;
  const api = factory(commonJS ? require("./character-profile-core.js") : root.ZetaCharacterProfileCore,
    commonJS ? require("./character-screen-reader.js") : root.ZetaCharacterScreenReader);
  if (commonJS) module.exports = api;
  else {
    root.ZetaCharacterProfileEditor = api;
    root.ZetaPrivacyContent?.register(isAllowed => api.install({ isAllowed, doc: root.document, chromeApi: root.chrome }));
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, Reader) {
  "use strict";
  const TTL_MS = 120000;
  const EDITORS = new Map([["대화 프로필 편집", "이 프로필 선택하기"], ["새 대화 프로필", "추가하기"]]);
  const messages = {
    TARGET: "열린 대화 프로필 편집창의 이름과 설명을 확인하지 못했습니다.",
    MULTIPLE: "편집할 대화 프로필이 여러 개입니다. 제타에서 적용할 프로필의 편집 버튼을 선택한 뒤 다시 적용해 주세요.",
    CHANGED: "확인한 뒤 프로필 창이나 입력 내용이 바뀌었습니다. 현재 입력을 확인하고 ‘적용 대상 확인’을 다시 눌러 주세요.",
    LIMIT: "제타 입력칸의 글자 수 한도를 넘었습니다. 미리보기 내용을 조정해 주세요.",
    APPLY: "입력 반영 결과를 확인하지 못했습니다. 제타의 이름과 설명을 확인해 주세요. 저장 버튼은 누르지 않았습니다."
  };
  class ProfileEditorError extends Error {
    constructor(code) { super(messages[code]); this.code = code; }
  }
  const fail = code => { throw new ProfileEditorError(code); };
  const text = node => (node?.textContent || "").replace(/\s+/g, " ").trim();
  function supportedPage(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
      if (url.hostname === "frame.pingpong.ai" && /^\/v[12]\/index\.html$/.test(url.pathname)) {
        const host = new URL(new URLSearchParams(url.hash.slice(1)).get("host"));
        return host.protocol === "https:" && !host.username && !host.password && !host.port
          && (host.hostname === "zeta-ai.io" || host.hostname.endsWith(".zeta-ai.io"));
      }
      return (url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))
        && /^\/(?:[a-z]{2}\/)?(?:rooms\/[A-Za-z0-9_-]+|plots\/[A-Za-z0-9_-]+\/profile)\/?$/.test(url.pathname);
    } catch { return false; }
  }
  // A room ID, referrer or frame host cannot establish which plot owns the editor.
  // Return only the ID visible on a supported plot page, never query strings or URLs.
  function plotMetadata(href) {
    const id = /\/plots\/([A-Za-z0-9_-]{1,128})\/profile\/?$/.exec(new URL(href).pathname)?.[1];
    return id ? { plotId: id } : {};
  }
  function visible(node, doc) {
    if (!node?.isConnected || !node.getClientRects().length) return false;
    for (let current = node; current; current = current.parentElement) {
      if (current.hidden || current.getAttribute("aria-hidden") === "true" || current.hasAttribute("data-zeta-probe-owned")) return false;
      const style = doc.defaultView.getComputedStyle(current);
      if (style.display === "none" || ["hidden", "collapse"].includes(style.visibility)) return false;
    }
    return true;
  }
  function maxLength(node, fallback) {
    const declared = node.getAttribute("maxlength");
    if (declared === null) return fallback;
    const limit = Number(declared);
    if (!Number.isSafeInteger(limit) || limit < 1) fail("TARGET");
    return Math.min(limit, fallback);
  }
  function findEditor(doc) {
    if (!supportedPage(doc.location.href)) return null;
    const found = [];
    for (const portal of doc.querySelectorAll("#portal-container")) {
      const headings = [...portal.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')]
        .filter(node => EDITORS.has(text(node)) && visible(node, doc));
      for (const heading of headings) {
        for (let scope = heading.parentElement; scope && portal.contains(scope); scope = scope.parentElement) {
          const names = [...scope.querySelectorAll("input")].filter(node => visible(node, doc)
            && (!node.type || node.type === "text") && node.getAttribute("placeholder") === "이름을 입력해주세요");
          const descriptions = [...scope.querySelectorAll("textarea")].filter(node => visible(node, doc));
          const select = [...scope.querySelectorAll("button")].filter(node => visible(node, doc) && text(node) === EDITORS.get(text(heading)));
          if (names.length === 1 && descriptions.length === 1 && select.length === 1 && text(scope).includes("설명")) {
            const name = names[0], description = descriptions[0];
            if (name.disabled || name.readOnly || description.disabled || description.readOnly) fail("TARGET");
            if (!found.some(item => item.name === name)) found.push({ root: scope, name, description,
              nameMaxLength: maxLength(name, 100), descriptionMaxLength: maxLength(description, 1000) });
            break;
          }
        }
      }
    }
    if (found.length > 1) fail("TARGET");
    return found[0] || null;
  }
  function setInput(doc, node, value) {
    const view = doc.defaultView;
    const prototype = node.tagName === "INPUT" ? view.HTMLInputElement.prototype : view.HTMLTextAreaElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) fail("APPLY");
    setter.call(node, value);
    node.dispatchEvent(new view.Event("input", { bubbles: true }));
    node.dispatchEvent(new view.Event("change", { bubbles: true }));
  }
  function accessibleName(node, doc) {
    const labelled = (node.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map(id => text(doc.getElementById?.(id))).filter(Boolean).join(" ");
    return (node.getAttribute("aria-label") || labelled || node.getAttribute("title") || text(node)).replace(/\s+/g, " ").trim();
  }
  // The first scene has a separate chooser in the chat frame. Its personal
  // cards use exactly the same pencil label as the recommended cards.
  function chooserControl(node, doc, allowPersonal = false) {
    for (let current = node; current; current = current.parentElement) {
      if (!allowPersonal && (current.getAttribute("role") === "group" || current.getAttribute("aria-label") === "My chat profiles")) return false;
      if (current.isContentEditable || current.getAttribute("data-key")?.startsWith("message-")) return false;
    }
    return visible(node, doc);
  }
  function chooserAction(doc, chooser) {
    const enabled = node => {
      if (!node || node.disabled || node.getAttribute("aria-disabled") === "true") return false;
      for (let parent = node; parent; parent = parent.parentElement) if (parent.hasAttribute("inert")) return false;
      return true;
    };
    // Count disabled cards too. A temporarily disabled second recommendation
    // must not cause us to pick the first one on the user's behalf.
    const controls = [...doc.querySelectorAll("button")].filter(node => chooserControl(node, doc));
    const pencils = controls.filter(node => accessibleName(node, doc) === "Edit chat profile");
    const selects = controls.filter(node => text(node) === "선택");
    const details = controls.filter(node => accessibleName(node, doc) === "Show profile details");
    if (pencils.length > 1 || selects.length > 1 || details.length > 1) fail("MULTIPLE");
    const pencil = pencils[0], select = selects[0];
    if (pencil || select || details.length || controls.some(node => accessibleName(node, doc) === "View image")) {
      if (!enabled(pencil) || !enabled(select) || pencil === select || pencil.parentElement?.tagName !== "DIV"
        || !pencil.parentElement.contains(select)) return null;
      return { kind: "edit-profile", node: pencil, label: "Edit chat profile", chooser, select };
    }
    // No recommended card. Only the group's add control opens a blank editor;
    // the neighbouring saved profile pencils must never be a fallback.
    const groups = [...doc.querySelectorAll('[role="group"]')].filter(node =>
      accessibleName(node, doc) === "My chat profiles" && chooserControl(node, doc, true));
    if (groups.length > 1) fail("MULTIPLE");
    if (!groups.length) return null;
    const adds = [...groups[0].querySelectorAll("button")].filter(node =>
      accessibleName(node, doc) === "대화 프로필 추가" && chooserControl(node, doc, true));
    if (adds.length > 1) fail("MULTIPLE");
    return enabled(adds[0]) ? { kind: "add-profile", node: adds[0], label: "대화 프로필 추가", chooser } : null;
  }
  function findNavigationAction(doc) {
    if (!supportedPage(doc.location.href) || findEditor(doc)) return null;
    const buttons = scope => [...scope.querySelectorAll('button, [role="button"], a[href]')]
      .filter(node => visible(node, doc) && !node.disabled && node.getAttribute("aria-disabled") !== "true");
    const choose = (nodes, kind) => {
      if (nodes.length > 1) fail("MULTIPLE");
      return nodes.length ? { node: nodes[0], kind, label: accessibleName(nodes[0], doc).slice(0, 200) } : null;
    };
    const dialogs = [...doc.querySelectorAll('[role="dialog"], dialog')].filter(node => visible(node, doc));
    const profileDialogs = dialogs.filter(node => accessibleName(node, doc) === "대화 프로필");
    if (profileDialogs.length > 1) fail("MULTIPLE");
    if (profileDialogs.length) {
      const controls = buttons(profileDialogs[0]);
      // The plot-specific profile is separate from the user's reusable profiles.
      const plotEdit = choose(controls.filter(node => accessibleName(node, doc) === "edit-my-plot-chat-profile"), "edit-profile");
      if (plotEdit) return plotEdit;
      const edits = controls.filter(node => /^(?:프로필 편집|대화 프로필 편집|edit-[A-Za-z0-9_-]+)$/.test(accessibleName(node, doc)));
      if (edits.length) return choose(edits, "edit-profile");
      return choose(controls.filter(node => accessibleName(node, doc) === "대화 프로필 추가"), "add-profile");
    }
    const menus = dialogs.filter(node => accessibleName(node, doc) === "Chat menu");
    if (menus.length > 1) fail("MULTIPLE");
    // The menu label and profile name may be adjacent DOM nodes without whitespace.
    if (menus.length) return choose(buttons(menus[0]).filter(node => /^대화\s*프로필/.test(accessibleName(node, doc))), "open-profiles");
    // Do not click controls behind an unrelated modal or episode chooser.
    if (dialogs.length) return null;
    const chooserTitles = [...doc.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]')]
      .filter(node => text(node) === "프로필을 선택하세요" && chooserControl(node, doc));
    if (chooserTitles.length > 1) fail("MULTIPLE");
    if (chooserTitles.length) return chooserAction(doc, chooserTitles[0]);
    // A long opening scene mounts its chooser only at the bottom. The reader
    // requires the first-scene marker, never a normal chat's scroll button.
    const scroll = Reader?.findFirstSceneScroll?.(doc);
    if (scroll) return choose([scroll], "scroll-scene");
    const controls = buttons(doc);
    const menu = choose(controls.filter(node => accessibleName(node, doc) === "Open chat menu"), "open-menu");
    if (menu) return menu;
    const pathname = new URL(doc.location.href).pathname;
    if (!/\/plots\/[A-Za-z0-9_-]+\/profile\/?$/.test(pathname)) return null;
    const resume = choose(controls.filter(node => ["이어서 대화하기", "이어하기"].includes(accessibleName(node, doc))), "enter-room");
    if (resume) return resume;
    return choose(controls.filter(node => ["대화 시작하기", "대화하기"].includes(accessibleName(node, doc))), "enter-room");
  }
  function createController({ doc, isAllowed = () => true, now = Date.now, randomUUID = () => globalThis.crypto.randomUUID(),
    settle = () => new Promise(resolve => setTimeout(resolve, 0)) }) {
    const documentToken = randomUUID();
    let snapshot = null, filling = false, navigationSnapshot = null, disposed = false;
    function destroy() {
      disposed = true;
      snapshot = navigationSnapshot = null;
    }
    function navigationProbe(beginOpen = false) {
      if (disposed || filling) return null;
      const action = findNavigationAction(doc);
      if (!action) { navigationSnapshot = null; return null; }
      const time = now();
      // Refresh stale, unused probes without permitting a consumed action to replay.
      const refreshUnused = navigationSnapshot && !navigationSnapshot.consumed
        && (navigationSnapshot.label !== action.label || time < navigationSnapshot.createdAt
          || time - navigationSnapshot.createdAt >= TTL_MS);
      // The editor opens in the top page. Its chooser can survive in the child
      // frame, so only a new explicit open may re-arm its pencil or add button.
      const reopenChooser = beginOpen && (action.chooser || action.kind === "scroll-scene") && navigationSnapshot?.consumed;
      if (!navigationSnapshot || reopenChooser || navigationSnapshot.node !== action.node || navigationSnapshot.kind !== action.kind
        || (!navigationSnapshot.consumed && (navigationSnapshot.chooser !== action.chooser || navigationSnapshot.select !== action.select))
        || navigationSnapshot.url !== doc.location.href || refreshUnused) {
        navigationSnapshot = { ...action, url: doc.location.href, actionToken: randomUUID(), createdAt: time, consumed: false };
      }
      const { actionToken, kind, label } = navigationSnapshot;
      return { documentToken, actionToken, kind, label, ...plotMetadata(navigationSnapshot.url) };
    }
    function navigate(message) {
      if (disposed || message.documentToken !== documentToken) return null;
      const saved = navigationSnapshot;
      if (filling || !saved || saved.consumed || message.actionToken !== saved.actionToken
        || saved.url !== doc.location.href || now() < saved.createdAt || now() - saved.createdAt >= TTL_MS) fail("CHANGED");
      const current = findNavigationAction(doc);
      if (!current || current.node !== saved.node || current.kind !== saved.kind || current.label !== saved.label
        || current.chooser !== saved.chooser || current.select !== saved.select) fail("CHANGED");
      saved.consumed = true;
      try { saved.node.click(); } catch { fail("TARGET"); }
      return { navigated: true };
    }
    function probe() {
      if (disposed || filling) return null;
      snapshot = null;
      const editor = findEditor(doc);
      if (!editor) return null;
      snapshot = { ...editor, url: doc.location.href, revisionToken: randomUUID(), createdAt: now(),
        nameValue: editor.name.value, descriptionValue: editor.description.value };
      return { documentToken, revisionToken: snapshot.revisionToken, name: snapshot.nameValue, ...plotMetadata(snapshot.url),
        descriptionChars: snapshot.descriptionValue.length, nameMaxLength: editor.nameMaxLength, descriptionMaxLength: editor.descriptionMaxLength };
    }
    function sameEditor(editor, saved) {
      return editor && editor.root === saved.root && editor.name === saved.name && editor.description === saved.description
        && editor.nameMaxLength === saved.nameMaxLength && editor.descriptionMaxLength === saved.descriptionMaxLength;
    }
    async function fill(message) {
      if (disposed || message.documentToken !== documentToken) return null;
      const saved = snapshot;
      snapshot = null;
      if (filling || !saved || message.revisionToken !== saved.revisionToken || doc.location.href !== saved.url
        || now() < saved.createdAt || now() - saved.createdAt >= TTL_MS) fail("CHANGED");
      const draft = Core.normalizeDraft(message.draft);
      const current = findEditor(doc);
      if (!sameEditor(current, saved) || current.name.value !== saved.nameValue || current.description.value !== saved.descriptionValue) fail("CHANGED");
      if (draft.name.length > current.nameMaxLength || draft.description.length > current.descriptionMaxLength) fail("LIMIT");
      const changes = [
        { key: "name", value: draft.name, old: saved.nameValue },
        { key: "description", value: draft.description, old: saved.descriptionValue }
      ].filter(item => item.value && item.value !== item.old);
      const written = [];
      filling = true;
      try {
        for (const change of changes) {
          if (disposed) fail("CHANGED");
          if (!sameEditor(findEditor(doc), saved) || doc.location.href !== saved.url) fail("CHANGED");
          if (saved[change.key].value !== change.old) fail("CHANGED");
          written.push(change);
          setInput(doc, saved[change.key], change.value);
        }
        await settle();
        if (disposed || !isAllowed()) fail("CHANGED");
        if (!sameEditor(findEditor(doc), saved) || doc.location.href !== saved.url
          || saved.name.value !== (draft.name || saved.nameValue)
          || saved.description.value !== (draft.description || saved.descriptionValue)) fail("APPLY");
        return { applied: true, saved: false };
      } catch (error) {
        // Do not inspect or mutate the editor again after the extension has locked.
        if (disposed || !isAllowed()) fail("CHANGED");
        // Restore only our own still-present draft values; never overwrite a subsequent user edit.
        for (const change of written.reverse()) {
          if (saved[change.key].isConnected && saved[change.key].value === change.value && doc.location.href === saved.url) {
            try { setInput(doc, saved[change.key], change.old); } catch { /* Keep the explicit failure outcome. */ }
          }
        }
        throw error instanceof ProfileEditorError ? error : new ProfileEditorError("APPLY");
      } finally { filling = false; }
    }
    return Object.freeze({ probe, fill, navigationProbe, navigate, documentToken, destroy });
  }
  function install({ doc, chromeApi, isAllowed = () => true }) {
    const controller = createController({ doc, isAllowed });
    function receive(message, sender, respond) {
      if (!isAllowed() || sender?.id !== chromeApi.runtime.id || sender.tab) return;
      const failure = error => ({ ok: false, code: error instanceof ProfileEditorError ? error.code : "TARGET",
        error: error instanceof ProfileEditorError ? error.message : messages.TARGET });
      if (message?.type === "ZETA_PROFILE_EDITOR_PROBE") {
        try { const editor = controller.probe(); if (editor) respond({ ok: true, editor }); }
        catch (error) { respond(failure(error)); }
      }
      if (message?.type === "ZETA_PROFILE_NAV_PROBE") {
        try { const navigation = controller.navigationProbe(message.beginOpen === true); if (navigation) respond({ ok: true, navigation }); }
        catch (error) { respond(failure(error)); }
      }
      if (message?.type === "ZETA_PROFILE_NAV_STEP" && message.documentToken === controller.documentToken) {
        try { respond({ ok: true, ...controller.navigate(message) }); }
        catch (error) { respond(failure(error)); }
      }
      if (message?.type === "ZETA_PROFILE_EDITOR_FILL" && message.documentToken === controller.documentToken) {
        controller.fill(message).then(result => respond({ ok: true, ...result })).catch(error => respond(failure(error)));
        return true;
      }
    }
    chromeApi.runtime.onMessage.addListener(receive);
    return Object.freeze({ ...controller, destroy() {
      controller.destroy();
      chromeApi.runtime.onMessage.removeListener?.(receive);
    } });
  }
  return Object.freeze({ createController, findEditor, findNavigationAction, supportedPage, install, ProfileEditorError });
});
