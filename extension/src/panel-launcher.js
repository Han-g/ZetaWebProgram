/* One external launcher; chat observation and editing controls stay in their own frame. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaPanelLauncher = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function chatFrameUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.hostname !== "frame.pingpong.ai"
        || url.username || url.password || url.port || url.pathname !== "/v1/index.html" || url.search) return null;
      const hosts = new URLSearchParams(url.hash.slice(1)).getAll("host");
      if (hosts.length !== 1) return null;
      const host = new URL(hosts[0]);
      if (host.protocol !== "https:" || host.username || host.password || host.port
        || !(host.hostname === "zeta-ai.io" || host.hostname.endsWith(".zeta-ai.io"))
        || host.pathname !== "/" || host.search || host.hash) return null;
      return url.href;
    } catch { return null; }
  }

  function createController({ doc, win, panel, sendMessage, extensionId, timeoutMs = 3000 }) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("패널 연결 대기 시간은 양수여야 합니다.");
    const isTop = win === win.top;
    let pending = null;
    let previous = null;
    let revision = 0;
    panel.setLauncherVisible(isTop);
    panel.setOpen(false);

    function snapshot() {
      const frames = [];
      if (isTop) {
        for (const node of doc.querySelectorAll("iframe")) {
          const url = chatFrameUrl(node.src || node.getAttribute?.("src"));
          if (!url || node.isConnected === false || !node.getClientRects?.().length) continue;
          const rect = node.getBoundingClientRect();
          const style = win.getComputedStyle(node);
          if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.right <= 0
            || rect.top >= win.innerHeight || rect.left >= win.innerWidth
            || style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse"
            || style.opacity === "0") continue;
          frames.push({ node, url });
        }
      }
      return { route: win.location.href, frames };
    }

    function same(left, right) {
      return !!left && !!right && left.route === right.route && left.frames.length === right.frames.length
        && left.frames.every((frame, index) => frame.node === right.frames[index].node && frame.url === right.frames[index].url);
    }

    function sync() {
      const next = snapshot();
      if (previous && !same(previous, next)) { revision++; panel.setOpen(false); }
      previous = next;
      return { isTop, frameCount: next.frames.length };
    }

    function failure(message) {
      panel.setOpen(true);
      panel.notify(message);
      return { ok: false, error: message };
    }

    function changeOpen(toggle = false) {
      if (!isTop) return Promise.resolve({ ok: false });
      if (pending) return pending;
      sync();
      const selected = previous;
      const selectedRevision = revision;
      // A visible local fallback panel must also fold on the same external
      // button, even while its chat frame is still disconnected or ambiguous.
      if (!selected.frames.length || (toggle && panel.isOpen())) {
        panel.setOpen(toggle ? !panel.isOpen() : true);
        return Promise.resolve({ ok: true });
      }
      if (selected.frames.length !== 1) {
        return Promise.resolve(failure("표시된 채팅 화면이 여러 개여서 진단 대상을 정하지 못했습니다. 사용할 채팅방 하나만 표시해 주세요."));
      }
      panel.setOpen(false);
      const current = () => selectedRevision === revision && same(selected, snapshot());
      pending = (async () => {
        // Defer dispatch until pending is assigned so repeated clicks share one request.
        await Promise.resolve();
        let timer;
        try {
          if (!current()) return { ok: false, stale: true };
          const response = await Promise.race([
            Promise.resolve().then(() => sendMessage({
              type: toggle ? "ZETA_PROBE_TOGGLE_CHAT" : "ZETA_PROBE_OPEN_CHAT", frameUrl: selected.frames[0].url
            })),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), timeoutMs); })
          ]);
          if (!current()) return { ok: false, stale: true };
          if (response?.ok === true) return { ok: true };
          return failure("채팅 진단 패널과 연결되지 않았습니다. 채팅 화면이 로드된 뒤 바깥쪽 ‘제타 진단 열기’를 눌러 주세요. 확장을 다시 로드한 직후라면 제타 탭을 한 번 새로고침해 주세요.");
        } catch {
          if (!current()) return { ok: false, stale: true };
          return failure("채팅 진단 패널의 응답을 받지 못했습니다. 채팅 화면이 로드된 뒤 바깥쪽 ‘제타 진단 열기’를 눌러 주세요. 확장을 다시 로드한 직후라면 제타 탭을 한 번 새로고침해 주세요.");
        } finally {
          clearTimeout(timer);
          pending = null;
        }
      })();
      return pending;
    }

    const open = () => changeOpen(false);
    const toggle = () => changeOpen(true);

    function receive(message, sender) {
      if (!extensionId || sender?.id !== extensionId) return null;
      if (message?.type === "ZETA_PROBE_OPEN" && isTop) return open();
      if (["ZETA_PROBE_OPEN_CHAT_FRAME", "ZETA_PROBE_TOGGLE_CHAT_FRAME"].includes(message?.type) && !isTop) {
        const ownUrl = chatFrameUrl(win.location.href);
        if (!ownUrl || ownUrl !== chatFrameUrl(message.frameUrl)) return null;
        // Read the owning panel's live state: its own fold button may have
        // changed it since the last command from the top document.
        panel.setOpen(message.type === "ZETA_PROBE_TOGGLE_CHAT_FRAME" ? !panel.isOpen() : true);
        return Promise.resolve({ ok: true });
      }
      return null;
    }

    sync();
    return Object.freeze({ open, toggle, sync, receive });
  }

  return Object.freeze({ chatFrameUrl, createController });
});
