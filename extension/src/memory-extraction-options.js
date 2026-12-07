/* Separate text-model controls; never receive or read an API key. */
(function () {
  "use strict";
  const Core = globalThis.ZetaMemoryExtractionCore;
  const ids = ["memory-extraction-form", "memory-extraction-enabled", "memory-extraction-provider", "memory-extraction-model",
    "memory-extraction-save", "memory-extraction-reload", "memory-extraction-permission", "memory-extraction-state", "memory-extraction-target"];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  if (!Core || !globalThis.chrome?.runtime?.sendMessage || ids.some(id => !ui[id])) return;
  let saved = null, busy = false, targetEpoch = 0;
  const state = (text, error = false) => { ui["memory-extraction-state"].textContent = text; ui["memory-extraction-state"].classList.toggle("error", error); };
  function controls() {
    for (const id of ["memory-extraction-enabled", "memory-extraction-provider", "memory-extraction-model", "memory-extraction-save", "memory-extraction-permission"]) ui[id].disabled = busy || !saved;
    ui["memory-extraction-reload"].disabled = busy;
  }
  async function request(type, data = {}) {
    let response;
    try { response = await chrome.runtime.sendMessage({ type, ...data }); }
    catch { throw new Error("확장 연결을 확인한 뒤 설정 화면을 다시 열어 주세요."); }
    if (!response?.ok) throw new Error(response?.error || "기억 추출 설정을 처리하지 못했습니다.");
    return response;
  }
  async function target() {
    const epoch = ++targetEpoch;
    let provider;
    try { provider = Core.getProvider(ui["memory-extraction-provider"].value); }
    catch { return; }
    let permission = false, hasKey = false;
    try {
      const [allowed, response] = await Promise.all([
        chrome.permissions.contains({ origins: [provider.origin] }), request("ZETA_IMAGE_SETTINGS_GET")
      ]);
      permission = allowed === true; hasKey = response.credentials?.[provider.id]?.hasKey === true;
    } catch { /* Status remains conservative without exposing raw storage data. */ }
    if (epoch !== targetEpoch) return;
    ui["memory-extraction-target"].textContent = `${provider.label} · ${provider.origin} · 키 ${hasKey ? "등록됨" : "필요"} · 접속 ${permission ? "허용됨" : "허용 필요"}`;
  }
  function draft() {
    return Core.normalizeSettings({ ...saved, enabled: ui["memory-extraction-enabled"].checked,
      providerId: ui["memory-extraction-provider"].value, modelId: ui["memory-extraction-model"].value });
  }
  function dirty() {
    if (!saved) return false;
    try { return JSON.stringify(draft()) !== JSON.stringify(saved); } catch { return true; }
  }
  async function load() {
    busy = true; controls();
    try {
      const response = await request("ZETA_MEMORY_EXTRACTION_SETTINGS_GET");
      saved = Core.normalizeSettings(response.settings);
      ui["memory-extraction-enabled"].checked = saved.enabled;
      ui["memory-extraction-provider"].value = saved.providerId;
      ui["memory-extraction-model"].value = saved.modelId;
      state(saved.enabled ? "자동 추출 켜짐 · 완료가 관측된 새 답변을 검토 대기 기억으로 저장합니다." : "자동 추출 꺼짐 · 외부로 대화를 보내지 않습니다.");
      await target();
    } catch (error) { state(error.message, true); }
    finally { busy = false; controls(); }
  }
  for (const provider of Core.PROVIDERS) {
    const option = document.createElement("option"); option.value = provider.id; option.textContent = provider.label;
    ui["memory-extraction-provider"].append(option);
  }
  ui["memory-extraction-provider"].addEventListener("change", () => {
    ui["memory-extraction-model"].value = Core.getProvider(ui["memory-extraction-provider"].value).defaultModel;
    state("선택을 바꿨습니다. 저장하면 새 기억 추출 요청에 적용됩니다."); target();
  });
  for (const id of ["memory-extraction-enabled", "memory-extraction-model"]) ui[id].addEventListener("input", () => {
    state("변경한 기억 추출 설정을 저장해 주세요.");
  });
  ui["memory-extraction-form"].addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !saved) return;
    busy = true; controls();
    try {
      const response = await request("ZETA_MEMORY_EXTRACTION_SETTINGS_SAVE", { settings: draft(), expectedRevision: saved.revision });
      saved = Core.normalizeSettings(response.settings);
      state(saved.enabled ? "자동 추출 설정을 저장했습니다. 키와 접속 권한이 준비되면 새 답변부터 추출합니다. 기존 대화는 진단 창의 추출 버튼을 사용하세요."
        : "자동 추출을 껐습니다. 저장된 기억은 유지됩니다.");
      await target();
    } catch (error) { state(error.message, true); }
    finally { busy = false; controls(); }
  });
  ui["memory-extraction-reload"].addEventListener("click", () => {
    if (busy) return;
    if (dirty() && !globalThis.confirm("저장하지 않은 기억 추출 선택을 취소하고 저장된 설정을 불러올까요?")) return;
    load();
  });
  ui["memory-extraction-permission"].addEventListener("click", async () => {
    if (busy || !saved) return;
    const provider = Core.getProvider(ui["memory-extraction-provider"].value);
    try {
      // Keep permissions.request in the actual click handler's user gesture.
      const granted = await chrome.permissions.request({ origins: [provider.origin] });
      state(granted ? "제공자 접속을 허용했습니다. 자동 추출 사용 여부는 위 설정을 저장해야 적용됩니다." : "접속 권한을 허용하지 않았습니다. 기억 추출 요청은 전송되지 않습니다.");
    } catch { state("제공자 접속 권한을 요청하지 못했습니다.", true); }
    target();
  });
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === "local" && changes[Core.SETTINGS_KEY] && !busy) state("저장된 기억 추출 설정이 변경되었습니다. 현재 입력은 유지됩니다. 필요하면 다시 불러와 주세요.");
    if (area === "session") target();
  });
  chrome.permissions?.onAdded?.addListener(target);
  chrome.permissions?.onRemoved?.addListener(target);
  controls(); load();
})();
