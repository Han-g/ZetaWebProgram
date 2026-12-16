/* The worker verifies consent and the unlocked session. No site data in the request. */
(function (root) {
  "use strict";
  const runtime = root.chrome?.runtime;
  if (!runtime?.id || !runtime.onMessage || root.ZetaPrivacyContent) return;
  const starts = new Set(), instances = new Map();
  let epoch = 0, enabled = false, suspended = false;

  function stop() {
    ++epoch;
    enabled = false;
    for (const instance of instances.values()) {
      try { instance?.destroy?.(); } catch { /* Dispose the other modules too. */ }
    }
    instances.clear();
  }
  function mount(start) {
    if (!enabled || instances.has(start)) return;
    // A reload can invalidate a script without delivering a final lock event.
    // Existing reader/timer callbacks must not survive into the next grant.
    const ticket = epoch;
    function current() {
      if (ticket !== epoch || !enabled) return false;
      try { if (runtime.id) return true; } catch { /* Invalid context. */ }
      stop();
      return false;
    }
    try {
      const instance = start(current);
      if (current()) instances.set(start, instance);
      else instance?.destroy?.();
    }
    catch { stop(); }
  }
  async function refresh() {
    // Retire readers immediately, even if the worker is slow or unavailable.
    stop();
    if (suspended) return;
    const ticket = epoch;
    try {
      const answer = await runtime.sendMessage({ type: "ZCA_ACCESS" });
      if (ticket !== epoch || answer?.ok !== true || answer.allowed !== true || !runtime.id) return;
      enabled = true;
      for (const start of starts) mount(start);
    } catch { /* Deny access on extension reload or runtime failure. */ }
  }
  root.ZetaPrivacyContent = Object.freeze({
    register(start) { starts.add(start); mount(start); }
  });
  runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "ZCA_ACCESS_CHANGED" || sender?.id !== runtime.id || sender.tab) return;
    refresh().then(() => respond({ ok: true }));
    return true;
  });
  // A page in the back/forward cache can miss a lock or a withdrawal.
  root.addEventListener("pagehide", () => { suspended = true; stop(); });
  root.addEventListener("pageshow", () => {
    if (suspended) { suspended = false; void refresh(); }
  });
  void refresh();
})(globalThis);
