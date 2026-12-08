/* Trusted options-page controls. Reuses the Google session key for character recommendations and images. */
(function () {
  "use strict";
  const Core = globalThis.ZetaImageSettingsCore;
  const ids = ["google-text-key-form", "google-text-key", "google-text-key-save", "google-text-key-delete",
    "google-text-permission", "google-text-key-state"];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  if (!Core || !globalThis.chrome?.runtime?.sendMessage || ids.some(id => !ui[id])) return;
  const origin = Core.getProvider("google").origin;
  let busy = false, ready = false, hasKey = false, allowed = false, epoch = 0, closed = false;
  const input = ui["google-text-key"];
  function message(text, error = false) {
    if (closed) return;
    ui["google-text-key-state"].textContent = text;
    ui["google-text-key-state"].classList.toggle("error", error);
  }
  function controls() {
    input.disabled = busy || !ready;
    ui["google-text-key-save"].disabled = busy || !ready || !input.value.trim();
    ui["google-text-key-delete"].disabled = busy || !ready || !hasKey;
    ui["google-text-permission"].disabled = busy || !ready || allowed;
    ui["google-text-key-form"].setAttribute("aria-busy", String(busy));
  }
  async function request(type, data = {}) {
    const result = await chrome.runtime.sendMessage({ type, ...data });
    if (!result?.ok) throw new Error("GOOGLE_KEY_REQUEST_FAILED");
    return result;
  }
  async function refresh(prefix = "") {
    const current = ++epoch;
    try {
      const [result, permission] = await Promise.all([
        request("ZETA_IMAGE_SETTINGS_GET"), chrome.permissions.contains({ origins: [origin] })
      ]);
      if (closed || current !== epoch) return;
      hasKey = result.credentials?.google?.hasKey === true;
      allowed = permission === true;
      message(`${prefix}Google · 키 ${hasKey ? "등록됨 (인증 미검증)" : "필요"} · 접속 ${allowed ? "허용됨" : "허용 필요"}`);
    } catch {
      if (closed || current !== epoch) return;
      hasKey = false; allowed = false;
      message("Google 키 상태를 확인하지 못했습니다. 확장 연결을 확인하세요. 입력한 키 원문은 표시하지 않습니다.", true);
    } finally {
      if (!closed && current === epoch) { ready = true; controls(); }
    }
  }
  input.addEventListener("input", controls);
  ui["google-text-key-form"].addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !ready || !input.value.trim()) return;
    let apiKey;
    try { apiKey = Core.normalizeApiKey(input.value); }
    catch { message("Google API 키 형식을 확인해 주세요. 공백·줄바꿈 없이 발급받은 키를 입력하세요.", true); return; }
    busy = true; ++epoch; controls();
    try {
      await request("ZETA_IMAGE_KEY_SET", { providerId: "google", apiKey });
      input.value = "";
      await refresh("Google 공용 키를 이번 세션에 등록했습니다. ");
    } catch {
      message("Google 키를 등록하지 못했습니다. 확장 연결을 확인한 뒤 다시 등록하세요.", true);
    } finally { apiKey = null; input.value = ""; busy = false; controls(); }
  });
  ui["google-text-key-delete"].addEventListener("click", async () => {
    if (busy || !ready || !hasKey) return;
    busy = true; ++epoch; controls();
    try {
      await request("ZETA_IMAGE_KEY_DELETE", { providerId: "google" });
      input.value = "";
      await refresh("캐릭터 추천·이미지 생성의 공용 Google 키를 삭제했습니다. ");
    } catch { message("Google 키를 삭제하지 못했습니다. 확장 연결을 확인해 주세요.", true); }
    finally { busy = false; controls(); }
  });
  ui["google-text-permission"].addEventListener("click", async () => {
    if (busy || !ready) return;
    busy = true; ++epoch; controls();
    try {
      // Keep the browser permission request directly in the user's click gesture.
      const granted = await chrome.permissions.request({ origins: [origin] });
      await refresh(granted ? "Google 접속을 허용했습니다. " : "Google 접속을 허용하지 않았습니다. ");
    } catch { message("Google 접속 권한을 요청하지 못했습니다. 다시 눌러 주세요.", true); }
    finally { busy = false; controls(); }
  });
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (!closed && !busy && area === "session" && changes[Core.keyStorageKey("google")]) refresh();
  });
  const permissionChanged = () => { if (!closed && !busy) refresh(); };
  chrome.permissions?.onAdded?.addListener(permissionChanged);
  chrome.permissions?.onRemoved?.addListener(permissionChanged);
  const setup = document.getElementById("character-api-setup");
  for (const link of document.querySelectorAll?.('a[href="#character-api-setup"]') || []) {
    link.addEventListener("click", () => { if (setup) setup.open = true; });
  }
  globalThis.addEventListener?.("pagehide", () => { closed = true; ++epoch; input.value = ""; });
  controls(); refresh();
})();
