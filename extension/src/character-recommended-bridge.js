/* Read-only recommended-profile collection across the observed Zeta chat frame.
   Navigation is limited to a single public profile -> room -> profile round trip. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.ZetaRecommendedProfileBridge = api;
    if (root.document && root.window && root.window !== root.window.top && root.ZetaCharacterScreenReader) {
      api.create({ doc: root.document, win: root.window, reader: root.ZetaCharacterScreenReader });
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const READ = "ZETA_RECOMMENDED_PROFILE_READ", RESULT = "ZETA_RECOMMENDED_PROFILE_RESULT", CANCEL = "ZETA_RECOMMENDED_PROFILE_CANCEL";
  const FRAME_ORIGIN = "https://frame.pingpong.ai", MAX_CHARS = 40000;
  const plain = value => value && typeof value === "object" && !Array.isArray(value);
  const text = node => (node?.textContent || "").replace(/\s+/g, " ").trim();
  function zetaUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.port && !url.username && !url.password
        && (url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io")) ? url : null;
    } catch { return null; }
  }
  function profileIdentity(value) {
    const url = zetaUrl(value);
    const match = url && /^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?plots\/([A-Za-z0-9_-]{1,128})\/profile\/?$/.exec(url.pathname);
    if (!match) return null;
    url.search = ""; url.hash = ""; url.pathname = url.pathname.replace(/\/$/, "");
    return { sourceUrl: url.href, origin: url.origin, id: match[1] };
  }
  function isRoomUrl(value) {
    const url = zetaUrl(value);
    return !!url && /^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?rooms\/[A-Za-z0-9_-]{1,128}\/?$/.test(url.pathname);
  }
  function frameUrl(value, parentOrigin) {
    try {
      const url = new URL(value);
      if (url.origin !== FRAME_ORIGIN || url.username || url.password || url.port || !/^\/v[12]\/index\.html$/.test(url.pathname)) return null;
      const host = new URLSearchParams(url.hash.slice(1)).get("host");
      if (host !== null) {
        const trustedHost = zetaUrl(host);
        if (!trustedHost || trustedHost.origin !== parentOrigin) return null;
      }
      return url;
    } catch { return null; }
  }
  function nonceValid(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value); }
  function validatedResult(value) {
    if (value === null) return null;
    if (!plain(value) || Object.keys(value).some(key => !["text", "count"].includes(key))
      || !Number.isSafeInteger(value.count) || value.count < 1 || value.count > MAX_CHARS
      || typeof value.text !== "string" || !value.text.trim() || value.text.length > MAX_CHARS) {
      throw new Error("추천 대화 프로필의 전체 읽기 결과를 확인하지 못했습니다.");
    }
    return { text: value.text, count: value.count };
  }
  function create({ doc, win, reader, timeoutMs = 8000, pollMs = 100, replyTimeoutMs = 1000,
    randomUUID = () => win.crypto.randomUUID() } = {}) {
    if (!doc || !win || typeof reader?.prepareRecommendedProfiles !== "function") throw new TypeError("추천 대화 프로필 읽기 모듈을 확인하지 못했습니다.");
    const timeout = Math.max(1, Math.min(8000, timeoutMs)), poll = Math.max(1, Math.min(250, pollMs));
    const replyTimeout = Math.max(1, Math.min(timeout, replyTimeoutMs));
    let destroyed = false, active = null, frameJob = null;
    const pending = new Set();
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const currentUrl = () => String(doc.location?.href || win.location?.href || "");
    const assertAlive = job => { if (destroyed || job?.cancelled) throw new Error("추천 대화 프로필 읽기가 취소되었습니다."); };
    const visible = node => {
      if (!node || node.isConnected === false || !node.getClientRects?.().length) return false;
      for (let cursor = node; cursor; cursor = cursor.parentElement) {
        if (cursor.hidden || cursor.hasAttribute?.("hidden") || cursor.hasAttribute?.("inert")
          || cursor.getAttribute?.("aria-hidden") === "true" || cursor.hasAttribute?.("data-zeta-probe-owned")) return false;
        const style = doc.defaultView?.getComputedStyle?.(cursor);
        if (style?.display === "none" || ["hidden", "collapse"].includes(style?.visibility)) return false;
      }
      return true;
    };
    const enabled = node => visible(node) && !node.disabled && node.getAttribute?.("aria-disabled") !== "true";
    const buttons = () => [...doc.querySelectorAll("button")].filter(visible);
    const noModal = () => {
      if ([...doc.querySelectorAll('[role="dialog"], dialog')].some(visible)) {
        throw new Error("제타에 다른 창이 열려 있습니다. 해당 창을 닫은 뒤 설정을 다시 불러와 주세요.");
      }
    };
    const uniqueButton = list => {
      if (list.length !== 1 || !enabled(list[0]) || typeof list[0].click !== "function") {
        throw new Error("추천 프로필을 읽을 이동 버튼을 하나로 확인하지 못했습니다. 현재 제타 화면을 확인해 주세요.");
      }
      return list[0];
    };
    const checkRoom = (expected, job) => {
      assertAlive(job);
      if (!isRoomUrl(expected) || currentUrl() !== expected) throw new Error("추천 프로필을 읽는 동안 채팅방이 바뀌었습니다. 현재 화면에서 다시 불러와 주세요.");
    };
    const findFrame = roomUrl => {
      const origin = new URL(roomUrl).origin;
      const frames = [...doc.querySelectorAll("iframe[src]")].filter(visible).map(node => {
        const url = frameUrl(node.getAttribute?.("src") || node.src, origin);
        return url && node.contentWindow ? { node, window: node.contentWindow, href: url.href, origin: url.origin } : null;
      }).filter(Boolean);
      if (frames.length > 1) throw new Error("읽을 제타 채팅 프레임이 여러 개입니다. 현재 화면 하나에서 다시 불러와 주세요.");
      return frames[0] || null;
    };
    async function frameRead(frame, roomUrl, job, budget) {
      const nonce = randomUUID();
      if (!nonceValid(nonce)) throw new Error("추천 프로필 읽기 요청을 준비하지 못했습니다.");
      const deadline = Date.now() + Math.max(1, budget);
      let onMessage, timer, monitor, settle, completed = false, acknowledged = false;
      const result = new Promise((resolve, reject) => {
        settle = (error, value) => {
          if (completed) return;
          completed = true; clearTimeout(timer); clearInterval(monitor); win.removeEventListener("message", onMessage); pending.delete(cancel);
          error ? reject(error) : resolve(value);
        };
        const cancel = () => settle(new Error("추천 대화 프로필 읽기가 취소되었습니다."));
        pending.add(cancel);
        onMessage = event => {
          const data = event.data;
          if (event.source !== frame.window || event.origin !== frame.origin || !plain(data)
            || data.type !== RESULT || data.nonce !== nonce || data.parentRoomUrl !== roomUrl) return;
          try {
            checkRoom(roomUrl, job);
            const live = findFrame(roomUrl);
            if (!live || live.node !== frame.node || live.window !== frame.window || live.href !== frame.href) throw new Error("읽는 동안 제타 채팅 프레임이 바뀌었습니다.");
            if (data.busy === true) return settle(null, { retry: true });
            if (data.pending === true) {
              // Only the initial acknowledgement extends the reply wait. A
              // multi-card expansion gets the remaining overall budget once.
              if (!acknowledged) {
                acknowledged = true; clearTimeout(timer);
                timer = setTimeout(() => settle(null, { retry: true }), Math.max(1, deadline - Date.now()));
              }
              return;
            }
            if (data.ok !== true) throw new Error(typeof data.error === "string" && data.error.length <= 400 ? data.error : "추천 대화 프로필 전체를 읽지 못했습니다.");
            settle(null, { value: validatedResult(data.result) });
          } catch (error) { settle(error); }
        };
        win.addEventListener("message", onMessage);
        timer = setTimeout(() => settle(null, { retry: true }), Math.max(1, Math.min(replyTimeout, budget)));
        monitor = setInterval(() => {
          try { checkRoom(roomUrl, job); }
          catch (error) { settle(error); }
        }, poll);
        try { frame.window.postMessage({ type: READ, nonce, parentRoomUrl: roomUrl }, frame.origin); }
        catch { settle(new Error("제타 채팅 프레임에 읽기 요청을 전달하지 못했습니다.")); }
      });
      try { return await result; }
      finally {
        try { frame.window.postMessage({ type: CANCEL, nonce, parentRoomUrl: roomUrl }, frame.origin); } catch { /* Detached frame; no further actions. */ }
      }
    }
    async function readInitial(job) {
      const roomUrl = currentUrl(); checkRoom(roomUrl, job);
      const deadline = Date.now() + timeout;
      let sawEmpty = false;
      do {
        checkRoom(roomUrl, job); noModal();
        const direct = await reader.prepareRecommendedProfiles(doc, { isCurrent: () => !destroyed && !job.cancelled && currentUrl() === roomUrl });
        checkRoom(roomUrl, job);
        if (direct !== null) return validatedResult(direct);
        const frame = findFrame(roomUrl);
        if (frame) {
          const response = await frameRead(frame, roomUrl, job, deadline - Date.now());
          checkRoom(roomUrl, job);
          if (Object.hasOwn(response, "value")) {
            if (response.value !== null) return response.value;
            sawEmpty = true;
          }
        } else if (buttons().some(button => button.getAttribute?.("aria-label") === "Open chat menu")) sawEmpty = true;
        if (Date.now() >= deadline) break;
        await pause(Math.min(poll, deadline - Date.now()));
      } while (Date.now() < deadline);
      checkRoom(roomUrl, job);
      if (sawEmpty) return null;
      throw new Error("추천 대화 프로필 읽기 응답을 기다리다 중단했습니다. 화면이 열린 뒤 다시 불러와 주세요.");
    }
    async function waitRoute(previous, accept, job) {
      const deadline = Date.now() + timeout;
      do {
        assertAlive(job);
        const value = currentUrl();
        if (value !== previous) {
          if (accept(value)) return value;
          throw new Error("추천 프로필을 읽는 동안 예상하지 않은 화면으로 이동했습니다. 현재 화면은 변경하지 않았습니다.");
        }
        noModal();
        await pause(Math.min(poll, Math.max(1, deadline - Date.now())));
      } while (Date.now() < deadline);
      throw new Error("추천 프로필을 읽을 화면으로 이동하지 못했습니다. 현재 화면을 확인해 주세요.");
    }
    async function openProfile(roomUrl, job) {
      checkRoom(roomUrl, job); noModal();
      const button = uniqueButton(buttons().filter(node => node.getAttribute?.("aria-label") === "Open plot profile"));
      button.click();
      const value = await waitRoute(roomUrl, next => profileIdentity(next)?.origin === new URL(roomUrl).origin, job);
      return profileIdentity(value).sourceUrl;
    }
    async function viaChat(expectedProfileUrl, job) {
      const expected = profileIdentity(expectedProfileUrl), before = currentUrl();
      if (!expected || expectedProfileUrl !== before) throw new Error("설정을 읽던 공개 프로필이 바뀌었습니다. 현재 화면에서 다시 불러와 주세요.");
      noModal();
      const controls = buttons(), resume = controls.filter(node => ["이어서 대화하기", "이어하기"].includes(text(node)));
      const target = uniqueButton(resume.length ? resume : controls.filter(node => ["대화 시작하기", "대화하기"].includes(text(node))));
      target.click();
      const roomUrl = await waitRoute(before, value => isRoomUrl(value) && new URL(value).origin === expected.origin, job);
      let value = null, failure = null;
      try { value = await readInitial(job); }
      catch (error) { failure = error; }
      finally {
        if (!destroyed && !job.cancelled && currentUrl() === roomUrl) {
          try {
            const returned = await openProfile(roomUrl, job);
            if (returned !== expected.sourceUrl) throw new Error("돌아온 공개 프로필이 처음 읽던 플롯과 다릅니다. 추천 프로필 자료를 적용하지 않았습니다.");
          } catch (error) { failure = error; }
        } else if (profileIdentity(currentUrl())?.sourceUrl !== expected.sourceUrl) {
          failure ||= new Error("읽는 동안 화면이 바뀌어 원래 프로필로 이동하지 않았습니다. 현재 화면에서 다시 불러와 주세요.");
        }
      }
      if (failure) throw failure;
      return value;
    }
    async function run(operation) {
      if (win !== win.top) throw new Error("추천 프로필 이동은 제타의 상위 화면에서만 실행할 수 있습니다.");
      assertAlive();
      if (active) throw new Error("추천 대화 프로필을 읽고 있습니다. 완료된 뒤 다시 눌러 주세요.");
      const job = { cancelled: false }; active = job;
      try { return await operation(job); }
      finally { if (active === job) active = null; }
    }
    const onFrameMessage = event => {
      if (destroyed || win === win.top || event.source !== win.parent || !zetaUrl(event.origin)) return;
      const data = event.data;
      if (!plain(data) || !nonceValid(data.nonce) || !isRoomUrl(data.parentRoomUrl)
        || new URL(data.parentRoomUrl).origin !== event.origin || !frameUrl(currentUrl(), event.origin)) return;
      if (data.type === CANCEL) {
        if (frameJob?.nonce === data.nonce && frameJob.parentRoomUrl === data.parentRoomUrl) frameJob.cancelled = true;
        return;
      }
      if (data.type !== READ) return;
      const reply = fields => {
        try { event.source.postMessage({ type: RESULT, nonce: data.nonce, parentRoomUrl: data.parentRoomUrl, ...fields }, event.origin); return true; }
        catch { return false; }
      };
      if (frameJob) { reply({ busy: true }); return; }
      const job = { nonce: data.nonce, parentRoomUrl: data.parentRoomUrl, location: currentUrl(), cancelled: false }; frameJob = job;
      if (!reply({ pending: true })) { frameJob = null; return; }
      const current = () => !destroyed && !job.cancelled && currentUrl() === job.location;
      Promise.resolve().then(() => reader.prepareRecommendedProfiles(doc, { isCurrent: current })).then(result => {
        if (current()) reply({ ok: true, result: validatedResult(result) });
      }).catch(error => {
        if (current()) reply({ ok: false, error: typeof error?.message === "string" && error.message.length <= 400 ? error.message : "추천 대화 프로필 전체를 읽지 못했습니다." });
      }).finally(() => { if (frameJob === job) frameJob = null; });
    };
    if (win !== win.top) win.addEventListener("message", onFrameMessage);
    return Object.freeze({
      hasMarker() {
        if (!profileIdentity(currentUrl()) || destroyed) return false;
        const roots = [...doc.querySelectorAll("#contents")].filter(visible);
        return roots.length === 1 && [...roots[0].querySelectorAll("button, a, span, p, div")]
          .some(node => visible(node) && text(node) === "추천 대화 프로필");
      },
      readInitialProfiles: () => run(readInitial),
      openPublicProfile: expectedRoomUrl => run(job => openProfile(expectedRoomUrl, job)),
      readViaChat: expectedProfileUrl => run(job => viaChat(expectedProfileUrl, job)),
      destroy() {
        destroyed = true;
        if (active) active.cancelled = true;
        if (frameJob) frameJob.cancelled = true;
        win.removeEventListener("message", onFrameMessage);
        for (const cancel of [...pending]) cancel();
      }
    });
  }
  return Object.freeze({ create, isRoomUrl, profileIdentity });
});
