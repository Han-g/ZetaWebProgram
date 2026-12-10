/* On-demand public character settings only. No dialogue observer or storage access. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.ZetaCharacterAdapter = api;
    if (root.document && root.chrome?.runtime?.id && !root.__zetaCharacterSetupInstalled) {
      root.__zetaCharacterSetupInstalled = true;
      api.install({ doc: root.document, win: root.window, chromeApi: root.chrome,
        reader: root.ZetaCharacterScreenReader, prompts: root.ZetaCharacterScreenPrompt,
        panels: root.ZetaCharacterPanel });
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  function install({ doc, win, chromeApi, reader, prompts, panels }) {
    // Profile-editor messages are handled by character-profile-editor in frames.
    if (win !== win.top) return null;
    let disposed = false, collecting = false;
    const active = () => !disposed;
    const service = prompts.createService({
      readCurrent: () => {
        if (!active()) throw new Error("이 페이지의 연결이 종료되었습니다. 현재 화면에서 다시 불러와 주세요.");
        return reader.readDocument(doc, win.location.href);
      },
      getIdentity: () => active() ? win.location.href : ""
    });
    async function collect() {
      if (collecting) throw new Error("화면 설정을 읽는 중입니다. 잠시 기다려 주세요.");
      collecting = true;
      const originalUrl = win.location.href;
      try {
        if (!active()) throw new Error("이 페이지의 연결이 종료되었습니다. 현재 화면에서 다시 불러와 주세요.");
        await reader.prepareDocument?.(doc, originalUrl);
        if (!active() || originalUrl !== win.location.href) throw new Error("읽는 동안 설정이나 페이지가 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
        const context = await service.collect();
        if (!active() || !service.isCurrent(context)) throw new Error("읽는 동안 설정이나 페이지가 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
        return context;
      } finally { collecting = false; }
    }
    const panel = panels.mount({
      async onImport() {
        const context = await collect();
        const response = await chromeApi.runtime.sendMessage({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context });
        if (response?.ok !== true || response.opened !== true) throw new Error(response?.error || "캐릭터 설정을 생성 화면에 전달하지 못했습니다.");
        const counts = [["episode", "에피소드"], ["concept", "소개"], ["character", "캐릭터"]]
          .map(([key, label]) => `${label} ${(context.fields[key] || "").length.toLocaleString("ko-KR")}자`).join(" · ");
        return `${counts}를 전달했습니다. 기존 초안은 작업 화면에서 확인하세요.`;
      },
      async onOpenOptions() {
        const response = await chromeApi.runtime.sendMessage({ type: "ZETA_IMAGE_SETTINGS_OPEN" });
        if (response?.ok !== true) throw new Error(response?.error || "프롬프트·이미지 생성 화면을 열지 못했습니다.");
        return "프롬프트·이미지 생성 화면을 열었습니다.";
      }
    });
    function receive(message, sender, respond) {
      if (!active() || sender?.id !== chromeApi.runtime.id) return;
      if (message?.type === "ZETA_CHARACTER_PANEL_OPEN") {
        panel.setOpen(true); respond({ ok: true }); return;
      }
      if (message?.type === "ZETA_CHARACTER_SCREEN_CONTEXT") {
        respond({ ok: true, sourceUrl: win.location.href }); return;
      }
      if (message?.type === "ZETA_CHARACTER_COLLECT") {
        collect().then(context => respond({ ok: true, ...context }))
          .catch(error => respond({ ok: false, error: error?.message || "프로필 설정을 읽지 못했습니다." }));
        return true;
      }
      if (message?.type === "ZETA_CHARACTER_SCREEN_READ" && message.kind === "lorebook") {
        respond({ ok: false, code: "FEATURE_UNAVAILABLE", error: "설정집은 링크만 수집합니다. 설정 불러오기를 다시 실행해 주세요." });
      }
    }
    chromeApi.runtime.onMessage.addListener(receive);
    function destroy() {
      if (disposed) return;
      disposed = true;
      chromeApi.runtime.onMessage.removeListener?.(receive);
      win.removeEventListener?.("pagehide", onPageHide);
      panel.destroy();
    }
    function onPageHide(event) { if (!event?.persisted) destroy(); }
    win.addEventListener?.("pagehide", onPageHide);
    return Object.freeze({ collect, destroy });
  }
  return Object.freeze({ install });
});
