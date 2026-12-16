/* On-demand public character settings only. No dialogue observer or storage access. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.ZetaCharacterAdapter = api;
    root.ZetaPrivacyContent?.register(isAllowed => api.install({ isAllowed, doc: root.document, win: root.window, chromeApi: root.chrome,
      reader: root.ZetaCharacterScreenReader, prompts: root.ZetaCharacterScreenPrompt, lorebooks: root.ZetaCharacterLorebookReader,
      panels: root.ZetaCharacterPanel, bridge: root.ZetaRecommendedProfileBridge }));
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  function install({ doc, win, chromeApi, reader, prompts, panels, bridge, lorebooks, isAllowed = () => true }) {
    // Profile-editor messages are handled by character-profile-editor in frames.
    if (win !== win.top) return null;
    let disposed = false, collecting = false;
    const active = () => !disposed && isAllowed();
    function assertActive() {
      if (!active()) throw new Error("이 페이지의 연결이 종료되었습니다. 현재 화면에서 다시 불러와 주세요.");
    }
    const service = prompts.createService({
      readCurrent: () => {
        assertActive();
        return reader.readDocument(doc, win.location.href);
      },
      getIdentity: () => active() ? win.location.href : ""
    });
    async function collect() {
      assertActive();
      if (collecting) throw new Error("화면 설정을 읽는 중입니다. 잠시 기다려 주세요.");
      collecting = true;
      const originalUrl = win.location.href;
      try {
        let profileUrl = originalUrl, profiles = null, attempted = false;
        if (recommended && bridge.isRoomUrl(originalUrl)) {
          attempted = true;
          profiles = await recommended.readInitialProfiles({ optional: true });
          assertActive();
          const openedProfile = await recommended.openPublicProfile(originalUrl);
          assertActive();
          profileUrl = win.location.href;
          if (bridge.profileIdentity && bridge.profileIdentity(profileUrl)?.sourceUrl !== openedProfile) {
            throw new Error("돌아온 공개 프로필의 출처를 확인하지 못했습니다. 현재 화면에서 다시 불러와 주세요.");
          }
        }
        await reader.prepareDocument?.(doc, profileUrl, { isCurrent: active });
        if (!active() || profileUrl !== win.location.href) throw new Error("읽는 동안 설정이나 페이지가 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
        const context = await service.collect();
        if (!active() || !service.isCurrent(context)) throw new Error("읽는 동안 설정이나 페이지가 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
        if (!attempted && recommended?.hasMarker()) {
          attempted = true;
          profiles = await recommended.readViaChat(profileUrl, {
            optional: true,
            async confirmNewChat(options) {
              const approved = await panel.confirmNewChat?.(options);
              assertActive();
              if (!service.isCurrent(context)) throw new Error("확인하는 동안 작품 설정이 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
              return approved;
            }
          });
          if (bridge.profileIdentity && bridge.profileIdentity(win.location.href)?.sourceUrl !== context.sources[0].url) {
            throw new Error("추천 프로필을 확인하는 동안 작품이 바뀌었습니다. 현재 프로필에서 다시 불러와 주세요.");
          }
        }
        assertActive();
        if (profiles?.skipped) {
          context.fields.recommendedProfile = "";
          context.warnings.unshift("새 대화방을 열지 않고 추천 대화 프로필을 건너뛰었습니다.");
        } else if (profiles) context.fields.recommendedProfile = profiles.text;
        else if (attempted) {
          context.fields.recommendedProfile = "";
          context.warnings.unshift("추천 대화 프로필의 초기 선택 목록을 확인하지 못해 건너뛰었습니다. 개인 프로필은 사용하지 않았습니다. 추천 카드가 있다면 첫 장면 맨 아래에서 카드가 보일 때 다시 불러와 주세요.");
        }
        if (Object.values(context.fields).reduce((sum, text) => sum + text.length, 0) > 40000) {
          throw new RangeError("추천 대화 프로필을 포함한 참고 자료가 합계 40,000자를 초과했습니다. 일부 내용을 제외하거나 자르지 않았습니다.");
        }
        if (lorebooks && context.sources.some(source => /\/lorebooks\//.test(source.url))) {
          const { books, failures } = await lorebooks.collect({ doc, win, sources: context.sources, active });
          assertActive();
          context.warnings = context.warnings.filter(line => !line.startsWith("설정집 링크만 수집했습니다.")
            && !line.startsWith("링크 본문과 접근 가능 여부는 확인하지 않았습니다."));
          if (books.length) {
            context.lorebooks = books;
            context.fields.worldbook = context.fields.worldbook.replace(/^설정집 링크만 수집했습니다\. 본문은 읽지 않았습니다\.\n/, "");
          }
          if (failures.length) {
            context.warnings.unshift(`설정집 ${failures.join(" · ")}. 해당 설정집은 링크만 전달합니다. 본문은 제타에서 ‘설정집 정보’를 연 뒤 따로 불러올 수 있습니다.`);
          }
        }
        context.warnings = [...new Set(context.warnings)].slice(0, 10);
        return context;
      } finally { collecting = false; }
    }
    const panel = panels.mount({
      async onImport() {
        const context = await collect();
        assertActive();
        const response = await chromeApi.runtime.sendMessage({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context });
        assertActive();
        if (response?.ok !== true || response.opened !== true) throw new Error(response?.error || "캐릭터 설정을 생성 화면에 전달하지 못했습니다.");
        const counts = [["episode", "에피소드"], ["concept", "소개"], ["character", "캐릭터"], ["recommendedProfile", "추천 프로필"]]
          .map(([key, label]) => `${label} ${(context.fields[key] || "").length.toLocaleString("ko-KR")}자`).join(" · ");
        const links = context.sources.filter(source => /\/lorebooks\//.test(source.url)).length;
        const bookStatus = links ? ` · 설정집 본문 ${context.lorebooks?.length || 0}/${links}개` : "";
        const hint = context.warnings.some(line => line.includes("초기 선택 목록"))
          ? "추천 목록 미확인 · 첫 장면 맨 아래에 추천 카드가 보이면 다시 불러와 주세요."
          : "기존 초안은 작업 화면에서 확인하세요.";
        return `${counts}${bookStatus}를 전달했습니다. ${hint}`;
      },
      async onOpenOptions() {
        assertActive();
        const response = await chromeApi.runtime.sendMessage({ type: "ZETA_IMAGE_SETTINGS_OPEN" });
        if (response?.ok !== true) throw new Error(response?.error || "캐릭터 작업 화면을 열지 못했습니다.");
        return "캐릭터 작업 화면을 열었습니다.";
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
        collect().then(context => { assertActive(); respond({ ok: true, ...context }); })
          .catch(error => respond({ ok: false, error: error?.message || "프로필 설정을 읽지 못했습니다." }));
        return true;
      }
      if (message?.type === "ZETA_CHARACTER_SCREEN_READ" && message.kind === "lorebook") {
        respond({ ok: false, code: "FEATURE_UNAVAILABLE", error: "설정집 본문은 제타 프로필이나 설정집 정보 화면에서 ‘설정 불러오기’를 눌러 읽을 수 있습니다." });
      }
    }
    // Register the bridge only after the panel has mounted successfully.
    let recommended;
    try {
      recommended = bridge?.create?.({ doc, win, reader, isAllowed });
      chromeApi.runtime.onMessage.addListener(receive);
    } catch (error) { destroy(); throw error; }
    function destroy() {
      if (disposed) return;
      disposed = true;
      chromeApi.runtime.onMessage.removeListener?.(receive);
      recommended?.destroy?.();
      win.removeEventListener?.("pagehide", onPageHide);
      panel.destroy();
    }
    function onPageHide(event) { if (!event?.persisted) destroy(); }
    win.addEventListener?.("pagehide", onPageHide);
    return Object.freeze({ collect, destroy });
  }
  return Object.freeze({ install });
});
