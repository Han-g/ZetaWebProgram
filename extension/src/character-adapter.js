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
    let disposed = false;
    const active = () => !disposed;
    const service = prompts.createService({
      readCurrent: () => {
        if (!active()) throw new Error("이 페이지의 연결이 종료되었습니다. 현재 화면에서 다시 불러와 주세요.");
        return reader.readDocument(doc, win.location.href);
      },
      getIdentity: () => active() ? win.location.href : "",
      readLorebook: async url => {
        const response = await chromeApi.runtime.sendMessage({ type: "ZETA_CHARACTER_LOREBOOK_READ", url });
        if (!response?.ok) throw new Error(response?.error || "연결된 설정집을 읽지 못했습니다.");
        return response;
      }
    });
    async function collect() {
      const context = await service.collect();
      if (!active() || !service.isCurrent(context)) throw new Error("읽는 동안 설정이나 페이지가 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
      return context;
    }
    const panel = panels.mount({
      async onImport() {
        const context = await collect();
        const response = await chromeApi.runtime.sendMessage({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context });
        if (response?.ok !== true || response.opened !== true) throw new Error(response?.error || "캐릭터 설정을 생성 화면에 전달하지 못했습니다.");
        return "설정을 생성 화면에 전달했습니다. 만들 캐릭터의 특성을 입력해 주세요.";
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
        try {
          const result = reader.readDocument(doc, win.location.href);
          respond({ ok: result.kind === "lorebook", ...result });
        } catch { respond({ ok: false, error: "공개 설정집 본문을 읽지 못했습니다." }); }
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
