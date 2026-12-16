/* Read-only recommended-profile collection across the observed Zeta chat frame.
   Navigation is limited to a single public profile -> room -> profile round trip. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.ZetaRecommendedProfileBridge = api;
    root.ZetaPrivacyContent?.register(isAllowed => {
      if (root.window === root.window.top) return;
      return api.create({ isAllowed, doc: root.document, win: root.window, reader: root.ZetaCharacterScreenReader });
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const READ = "ZETA_RECOMMENDED_PROFILE_READ", RESULT = "ZETA_RECOMMENDED_PROFILE_RESULT", CANCEL = "ZETA_RECOMMENDED_PROFILE_CANCEL";
  const READY = "ZETA_RECOMMENDED_PROFILE_READY", CONNECT = "ZETA_RECOMMENDED_PROFILE_CONNECT";
  const CONNECTED = "ZETA_RECOMMENDED_PROFILE_CONNECTED", DISCONNECT = "ZETA_RECOMMENDED_PROFILE_DISCONNECT";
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
  function create({ doc, win, reader, isAllowed = () => true, timeoutMs = 8000, pollMs = 100, replyTimeoutMs = 1000, portTtlMs = 30000,
    randomUUID = () => win.crypto.randomUUID(), makeChannel = () => new win.MessageChannel() } = {}) {
    if (!doc || !win || typeof reader?.prepareRecommendedProfiles !== "function") throw new TypeError("추천 대화 프로필 읽기 모듈을 확인하지 못했습니다.");
    const timeout = Math.max(1, Math.min(8000, timeoutMs)), poll = Math.max(1, Math.min(250, pollMs));
    const replyTimeout = Math.max(1, Math.min(timeout, replyTimeoutMs));
    const portTtl = Math.max(timeout + 1, Math.min(120000, portTtlMs));
    const idleTtl = Math.max(replyTimeout, Math.min(2000, portTtl));
    const isTop = win === win.top;
    let destroyed = false, suspended = false, active = null, frameJob = null, transport = null, offer = null, maintenance = null;
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    const currentUrl = () => String(doc.location?.href || win.location?.href || "");
    const assertAlive = job => { if (destroyed || suspended || job?.cancelled || !isAllowed()) throw new Error("추천 대화 프로필 읽기가 취소되었습니다."); };
    const newNonce = () => { const nonce = randomUUID(); if (!nonceValid(nonce)) throw new Error("추천 프로필 읽기 요청을 준비하지 못했습니다."); return nonce; };
    const documentId = isTop ? null : newNonce();
    const closePort = port => { if (!port) return; port.onmessage = null; port.onmessageerror = null; try { port.close(); } catch { /* Detached channel. */ } };
    const sendPort = (port, value) => { try { port.postMessage(value); return true; } catch { return false; } };
    const portLike = port => port && typeof port.postMessage === "function" && typeof port.close === "function";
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
    const envelope = session => ({ documentId: session.documentId, offerId: session.offerId,
      connectNonce: session.connectNonce, parentRoomUrl: session.roomUrl });
    function closeTransport() {
      const session = transport; if (!session) return;
      transport = null;
      if (session.waiter) {
        if (!destroyed) sendPort(session.port, { type: CANCEL, ...envelope(session), requestNonce: session.waiter.nonce });
        session.waiter.finish(null, { retry: true });
      }
      if (!destroyed) sendPort(session.port, { type: DISCONNECT, ...envelope(session) });
      session.frame.node.removeEventListener?.("load", session.onLoad);
      session.observer?.disconnect(); closePort(session.port);
    }
    function currentTransport(session) {
      if (!session || session !== transport || destroyed || suspended || !isAllowed() || currentUrl() !== session.roomUrl
        || Date.now() - session.createdAt >= portTtl
        || (!session.waiter && Date.now() - session.usedAt >= (session.ready ? idleTtl : replyTimeout))) return false;
      const frame = findFrame(session.roomUrl);
      return !!frame && frame.node === session.frame.node && frame.window === session.frame.window && frame.href === session.frame.href;
    }
    const matchesSession = (data, session) => plain(data) && data.documentId === session.documentId && data.offerId === session.offerId
      && data.connectNonce === session.connectNonce && data.parentRoomUrl === session.roomUrl;
    function onReady(event) {
      const data = event.data;
      if (!plain(data) || data.type !== READY) return;
      const ports = [...(event.ports || [])], port = ports[0];
      const discard = () => ports.forEach(closePort);
      if (destroyed || suspended || !isAllowed() || !isTop || ports.length !== 1 || !portLike(port)
        || data.protocol !== 1 || !nonceValid(data.documentId) || !nonceValid(data.offerId)
        || event.origin !== FRAME_ORIGIN || !isRoomUrl(currentUrl())) { discard(); return; }
      let frame;
      try { frame = findFrame(currentUrl()); } catch { discard(); return; }
      if (!frame || event.source !== frame.window || data.frameUrl !== frame.href
        || !frameUrl(data.frameUrl, new URL(currentUrl()).origin)) { discard(); return; }
      closeTransport();
      const session = { port, frame, documentId: data.documentId, offerId: data.offerId, connectNonce: newNonce(),
        roomUrl: currentUrl(), createdAt: Date.now(), usedAt: Date.now(), ready: false, waiter: null, observer: null };
      transport = session;
      session.onLoad = () => { if (transport === session) closeTransport(); };
      frame.node.addEventListener?.("load", session.onLoad);
      if (typeof win.MutationObserver === "function") {
        session.observer = new win.MutationObserver(() => { if (transport === session) closeTransport(); });
        session.observer.observe(frame.node, { attributes: true, attributeFilter: ["src"] });
      }
      port.onmessage = message => {
        const value = message.data;
        try {
          if (!currentTransport(session)) { if (transport === session) closeTransport(); return; }
          if (!matchesSession(value, session)) return;
          if (value.type === CONNECTED) { session.ready = true; session.usedAt = Date.now(); return; }
          const waiter = session.waiter;
          if (value.type !== RESULT || !waiter || value.requestNonce !== waiter.nonce) return;
          if (value.busy === true) return waiter.finish(null, { retry: true });
          if (value.pending === true) return;
          if (value.ok !== true) throw new Error(typeof value.error === "string" && value.error.length <= 400 ? value.error : "추천 대화 프로필 전체를 읽지 못했습니다.");
          waiter.finish(null, { value: validatedResult(value.result) });
        } catch (error) { session.waiter?.finish(error); if (transport === session) closeTransport(); }
      };
      port.onmessageerror = () => { if (transport === session) closeTransport(); };
      port.start?.();
      if (!sendPort(port, { type: CONNECT, ...envelope(session) })) closeTransport();
    }
    async function frameRead(frame, roomUrl, job, budget) {
      const session = transport;
      if (!currentTransport(session) || !session.ready || session.frame.node !== frame.node) return { retry: true };
      checkRoom(roomUrl, job);
      const nonce = newNonce(); session.usedAt = Date.now();
      return new Promise((resolve, reject) => {
        let timer, finished = false;
        const finish = (error, value) => {
          if (finished) return; finished = true; clearTimeout(timer);
          session.waiter = null; session.usedAt = Date.now();
          error ? reject(error) : resolve(value);
        };
        session.waiter = { nonce, finish };
        timer = setTimeout(() => {
          sendPort(session.port, { type: CANCEL, ...envelope(session), requestNonce: nonce });
          finish(new Error("추천 대화 프로필 읽기 응답을 기다리다 중단했습니다. 화면이 열린 뒤 다시 불러와 주세요."));
          if (transport === session) closeTransport();
        }, Math.max(1, budget));
        if (!sendPort(session.port, { type: READ, ...envelope(session), requestNonce: nonce })) closeTransport();
      });
    }
    async function readInitial(job) {
      assertAlive(job);
      const roomUrl = currentUrl(); checkRoom(roomUrl, job);
      const deadline = Date.now() + timeout;
      let sawEmpty = false;
      do {
        checkRoom(roomUrl, job); noModal();
        const direct = await reader.prepareRecommendedProfiles(doc, { isCurrent: () => !destroyed && !job.cancelled && isAllowed() && currentUrl() === roomUrl });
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
        }
        if (Date.now() >= deadline) break;
        await pause(Math.min(poll, deadline - Date.now()));
      } while (Date.now() < deadline);
      checkRoom(roomUrl, job);
      if (sawEmpty) return null;
      throw new Error("추천 대화 프로필 읽기 연결이 준비되지 않았습니다. 제타 채팅 화면이 열린 뒤 다시 불러와 주세요.");
    }
    // Settings imports can use the episode alone. Only a failed card read is
    // optional. Losing the room, consent, or the return route still stops import.
    async function readCardSet(job, optional) {
      const roomUrl = currentUrl();
      try { return await readInitial(job); }
      catch (error) {
        if (!optional) throw error;
        checkRoom(roomUrl, job);
        noModal();
        return null;
      }
    }
    async function waitRoute(previous, accept, job, intermediate = null) {
      const deadline = Date.now() + timeout;
      let waitingAt = previous;
      do {
        assertAlive(job);
        const value = currentUrl();
        if (value !== waitingAt) {
          if (accept(value)) return value;
          // Starting a new chat may briefly show that plot's main page.
          // Only allow this hop once, without clicking again or resetting the deadline.
          const url = zetaUrl(value);
          if (!intermediate || waitingAt !== previous || !url || url.origin !== intermediate.origin
            || url.pathname.replace(/\/$/, "") !== intermediate.pathname) {
            throw new Error("추천 프로필을 읽는 동안 예상하지 않은 화면으로 이동했습니다. 현재 화면은 변경하지 않았습니다.");
          }
          waitingAt = value;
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
    async function viaChat(expectedProfileUrl, job, { optional = false, confirmNewChat } = {}) {
      const expected = profileIdentity(expectedProfileUrl), before = currentUrl();
      if (!expected || expectedProfileUrl !== before) throw new Error("설정을 읽던 공개 프로필이 바뀌었습니다. 현재 화면에서 다시 불러와 주세요.");
      noModal();
      const controls = buttons(), resume = controls.filter(node => ["이어서 대화하기", "이어하기"].includes(text(node)));
      const candidates = resume.length ? resume : controls.filter(node => ["대화 시작하기", "대화하기"].includes(text(node)));
      if (optional && (candidates.length !== 1 || !enabled(candidates[0]))) return null;
      const target = uniqueButton(candidates);
      if (!resume.length) {
        // A read must never start a new conversation without a fresh opt-in.
        // The route timeout starts only after the decision, not while waiting.
        const label = text(target);
        const isCurrent = () => !destroyed && !suspended && !job.cancelled && isAllowed() && currentUrl() === before;
        const accepted = await confirmNewChat?.({ isCurrent });
        assertAlive(job);
        if (currentUrl() !== before) throw new Error("확인하는 동안 작품이 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
        noModal();
        if (accepted !== true) return { skipped: true };
        const now = buttons().filter(node => ["이어서 대화하기", "이어하기", "대화 시작하기", "대화하기"].includes(text(node)));
        if (doc.hidden || uniqueButton(now) !== target || text(target) !== label) {
          throw new Error("확인하는 동안 대화 시작 화면이 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
        }
      }
      const plot = new URL(expected.sourceUrl);
      plot.pathname = plot.pathname.replace(/\/profile$/, "");
      const interrupt = event => { if (event.isTrusted) job.cancelled = true; };
      let roomUrl;
      win.addEventListener("pointerdown", interrupt, true);
      win.addEventListener("keydown", interrupt, true);
      try {
        target.click();
        roomUrl = await waitRoute(before, value => isRoomUrl(value) && new URL(value).origin === expected.origin, job, plot);
      } finally {
        win.removeEventListener("pointerdown", interrupt, true);
        win.removeEventListener("keydown", interrupt, true);
      }
      let value = null, failure = null;
      try { value = await readCardSet(job, optional); }
      catch (error) { failure = error; }
      finally {
        if (!destroyed && !job.cancelled && currentUrl() === roomUrl) {
          try {
            const returned = await openProfile(roomUrl, job);
            if (returned !== expected.sourceUrl) throw new Error("돌아온 공개 프로필이 처음 읽던 플롯과 다릅니다. 추천 프로필 자료를 적용하지 않았습니다.");
          } catch (error) { failure = error; }
        } else if (!destroyed && !job.cancelled && profileIdentity(currentUrl())?.sourceUrl !== expected.sourceUrl) {
          failure ||= new Error("읽는 동안 화면이 바뀌어 원래 프로필로 이동하지 않았습니다. 현재 화면에서 다시 불러와 주세요.");
        }
      }
      if (failure) throw failure;
      assertAlive(job);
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
    function closeOffer() {
      const session = offer; if (!session) return;
      offer = null;
      if (frameJob?.offer === session) { frameJob.cancelled = true; frameJob = null; }
      closePort(session.port);
    }
    function parentOrigin() {
      try {
        const host = new URLSearchParams(new URL(currentUrl()).hash.slice(1)).get("host");
        const parent = zetaUrl(host === null ? doc.referrer : host);
        return parent && frameUrl(currentUrl(), parent.origin) ? parent.origin : null;
      } catch { return null; }
    }
    function currentOffer(session) {
      return !!session && offer === session && !destroyed && !suspended && isAllowed() && currentUrl() === session.location
        && Date.now() - session.createdAt < portTtl
        && (frameJob?.offer === session || Date.now() - session.usedAt < (session.connected ? idleTtl : replyTimeout));
    }
    function advertise() {
      if (isTop || destroyed || suspended || offer) return;
      const origin = parentOrigin(); if (!origin) return;
      let channel;
      try { channel = makeChannel(); } catch { return; }
      if (!portLike(channel?.port1) || !portLike(channel?.port2)) { closePort(channel?.port1); closePort(channel?.port2); return; }
      const session = { port: channel.port1, documentId, offerId: newNonce(), location: currentUrl(), origin,
        createdAt: Date.now(), usedAt: Date.now(), connected: false, connectNonce: null, roomUrl: null };
      offer = session;
      const reply = (type, fields = {}) => sendPort(session.port, { type, ...envelope(session), ...fields });
      session.port.onmessage = event => {
        const data = event.data;
        if (!currentOffer(session)) { if (offer === session) closeOffer(); return; }
        if (!plain(data) || data.documentId !== documentId || data.offerId !== session.offerId) return;
        if (data.type === CONNECT) {
          if (!nonceValid(data.connectNonce) || !isRoomUrl(data.parentRoomUrl)
            || new URL(data.parentRoomUrl).origin !== session.origin
            || (session.connected && (session.connectNonce !== data.connectNonce || session.roomUrl !== data.parentRoomUrl))) return;
          session.connectNonce = data.connectNonce; session.roomUrl = data.parentRoomUrl;
          session.connected = true; session.usedAt = Date.now(); reply(CONNECTED); return;
        }
        if (!session.connected || !matchesSession(data, session)) return;
        if (data.type === DISCONNECT) { closeOffer(); return; }
        if (data.type === CANCEL) {
          if (frameJob?.offer === session && frameJob.nonce === data.requestNonce) { frameJob.cancelled = true; frameJob = null; }
          return;
        }
        if (data.type !== READ || !nonceValid(data.requestNonce)) return;
        if (frameJob) { reply(RESULT, { requestNonce: data.requestNonce, busy: true }); return; }
        const job = { nonce: data.requestNonce, offer: session, cancelled: false, deadline: Date.now() + timeout };
        frameJob = job; session.usedAt = Date.now();
        const current = () => !job.cancelled && frameJob === job && currentOffer(session) && Date.now() < job.deadline;
        reply(RESULT, { requestNonce: job.nonce, pending: true });
        Promise.resolve().then(() => reader.prepareRecommendedProfiles(doc, { isCurrent: current })).then(result => {
          if (current()) reply(RESULT, { requestNonce: job.nonce, ok: true, result: validatedResult(result) });
        }).catch(error => {
          if (current()) reply(RESULT, { requestNonce: job.nonce, ok: false,
            error: typeof error?.message === "string" && error.message.length <= 400 ? error.message : "추천 대화 프로필 전체를 읽지 못했습니다." });
        }).finally(() => { if (frameJob === job) frameJob = null; session.usedAt = Date.now(); });
      };
      session.port.onmessageerror = () => { if (offer === session) closeOffer(); };
      session.port.start?.();
      try {
        // The loaded child initiates the connection. The parent never sends a
        // window message to an iframe whose src may still be about:blank.
        win.parent.postMessage({ type: READY, protocol: 1, documentId, offerId: session.offerId,
          frameUrl: session.location }, origin, [channel.port2]);
      } catch { closePort(channel.port2); closeOffer(); }
    }
    function maintain() {
      if (destroyed || suspended || !isAllowed()) return;
      if (isTop) {
        try { if (transport && !currentTransport(transport)) closeTransport(); }
        catch { closeTransport(); }
      } else {
        if (frameJob && Date.now() >= frameJob.deadline) { frameJob.cancelled = true; frameJob = null; closeOffer(); }
        if (offer && !currentOffer(offer)) closeOffer();
        advertise();
      }
    }
    function onPageHide() {
      suspended = true; if (active) active.cancelled = true;
      clearInterval(maintenance); maintenance = null;
      closeTransport(); closeOffer();
    }
    function onPageShow() {
      if (destroyed) return;
      suspended = false;
      if (!maintenance) maintenance = setInterval(maintain, poll);
      maintain();
    }
    if (isTop) win.addEventListener("message", onReady);
    win.addEventListener("pagehide", onPageHide); win.addEventListener("pageshow", onPageShow);
    win.addEventListener("hashchange", maintain); win.addEventListener("popstate", maintain);
    onPageShow();
    return Object.freeze({
      hasMarker() {
        if (destroyed || !profileIdentity(currentUrl())) return false;
        const roots = [...doc.querySelectorAll("#contents")].filter(visible);
        return roots.length === 1 && [...roots[0].querySelectorAll("button, a, span, p, div")]
          .some(node => visible(node) && text(node) === "추천 대화 프로필");
      },
      readInitialProfiles: ({ optional = false } = {}) => run(job => readCardSet(job, optional)),
      openPublicProfile: expectedRoomUrl => run(job => openProfile(expectedRoomUrl, job)),
      readViaChat: (expectedProfileUrl, options) => run(job => viaChat(expectedProfileUrl, job, options)),
      destroy() {
        destroyed = true;
        if (active) active.cancelled = true;
        clearInterval(maintenance); maintenance = null;
        closeTransport(); closeOffer();
        win.removeEventListener("message", onReady);
        win.removeEventListener("pagehide", onPageHide); win.removeEventListener("pageshow", onPageShow);
        win.removeEventListener("hashchange", maintain); win.removeEventListener("popstate", maintain);
      }
    });
  }
  return Object.freeze({ create, isRoomUrl, profileIdentity });
});
