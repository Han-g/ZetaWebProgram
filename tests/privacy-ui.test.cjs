"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const {webcrypto:crypto} = require("node:crypto");
const read = file => fs.readFileSync(path.join(__dirname,"../extension",file), "utf8");
function session() {
  const local={}, memory={}, listeners=[];
  // Mimic separate requests and transaction completion in the extension origin.
  const keys = new Map();
  const indexedDB = { open() {
    const req = { result: { close() {}, transaction() {
      const tx = { objectStore() {
        return {
          add(value,id) { keys.set(id, structuredClone(value)); return {result:id}; },
          get(id) { return {result:structuredClone(keys.get(id))}; },
          delete(id) { keys.delete(id); return {result:undefined}; }
        };
      }};
      queueMicrotask(() => tx.oncomplete());
      return tx;
    }}};
    queueMicrotask(() => req.onsuccess());
    return req;
  }};
  const area=(data,name)=>({
    async setAccessLevel(opt) { assert.equal(opt.accessLevel,"TRUSTED_CONTEXTS"); },
    async get(keys) {
      return Object.fromEntries([keys].flat().filter(k=>k in data).map(k=>[k,structuredClone(data[k])]));
    },
    async getBytesInUse(keys){return keys.some(k=>k in data) ? 100 : 0;},
    async set(obj) {
      const changes={};
      for(const [k,v] of Object.entries(obj)){changes[k]={oldValue:data[k],newValue:v}; data[k]=structuredClone(v);}
      for (const fn of listeners) fn(changes,name);
    },
    async remove(keys) {
      const changes={};
      for(const k of [keys].flat()) if (k in data){changes[k]={oldValue:data[k]};delete data[k];}
      if(Object.keys(changes).length) for(const fn of listeners) fn(changes,name);
    }
  });
  return { local,memory,keys,indexedDB, storage:{local:area(local,"local"),session:area(memory,"session"),onChanged:{addListener(fn){listeners.push(fn);}}} };
}
async function waitFor(predicate, why) {
  for (let i=0;i<1000;i++){ if(predicate())return;await new Promise(done=>setTimeout(done,5));}
  assert.fail(why);
}
function mount(name,store) {
  const html=read(name+".html");
  const ids=new Map(),scripts=[],seen=[];
  let reloaded=false;
  const element=(source="")=>({
    hidden:/\bhidden\b/.test(source),checked:/\bchecked\b/.test(source),value:"",dataset:{},events:{},textContent:"",
    addEventListener(type,fn){this.events[type]=fn;}, focus(){},
    append(el){el.parent=this;},after(){},replaceChildren(){this.cleared=true;},querySelector(){return this;},
    querySelectorAll(){return scripts;}, fire(type="click"){this.events[type]({preventDefault(){}});}
  });
  for(const match of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)){
    assert.ok(!ids.has(match[1]),match[1]);ids.set(match[1],element(match[0]));
  }
  const by=k=>ids.get("privacy-"+k);
  assert.ok(by("workspace").hidden);
  const template=html.match(/<template id="private-scripts">([\s\S]*?)<\/template>/)[1];
  for (const [,src] of template.matchAll(/<script src="([^"]+)"/g)) {
    assert.ok(read(src).length);scripts.push({getAttribute:()=>src});
  }
  assert.deepEqual([...html.replace(template,"").matchAll(/<script src="([^"]+)"/g)].map(m=>m[1]),["src/privacy-vault.js","src/privacy-ui.js"]);
  ids.get("private-scripts").content=element();
  const document={getElementById:id=>ids.get(id), createElement:()=>element(),
    querySelectorAll:()=>[...ids.values()].filter(x=>x.events.click),body:{
      classList:{contains:()=>name==="popup"},append(el){seen.push(el.src);el.onload();}
    }};
  const scope=vm.createContext({crypto, TextEncoder, TextDecoder, btoa, atob, document,indexedDB:store.indexedDB,addEventListener(){},
    chrome:{storage:store.storage,runtime:{getURL:x=>"chrome-extension://example/"+x}},
    location:{pathname:"/"+name+".html",replace(){reloaded=true;}}});
  for (const src of ["src/privacy-vault.js","src/privacy-ui.js"]) vm.runInContext(read(src),scope);
  return {by,seen,scripts,scope,wait:async()=>waitFor(()=>!by("accept").disabled,"busy"), reloaded:()=>reloaded};
}

for(const name of ["popup","options"]) test(name+" opens only after consent and correct password, wipes on withdrawal",async ()=>{
  const st=session(),ui=mount(name,st), {by}=ui;
  await ui.wait(); assert.equal(by("notice").hidden,false);
  by("decline").fire();assert.equal(by("declined").hidden,false);
  assert.deepEqual(ui.seen,[]); assert.deepEqual(st.local,{});
  by("return").fire(); await ui.wait();
  by("opt-in").checked=true; by("opt-in").fire("change");
  assert.match(by("accept").textContent,/암호 설정/);
  by("accept").fire();await ui.wait();
  assert.equal(by("form").hidden,false);assert.equal(by("locked-actions").hidden,false);
  by("pass").value="fictional-secret-001";by("confirm").value="different";
  by("form").fire("submit");await ui.wait();assert.match(by("status").textContent,/일치하지/);
  assert.deepEqual(ui.seen,[]);
  by("confirm").value=by("pass").value;by("form").fire("submit");await ui.wait();
  assert.equal(by("pass").value,"");assert.equal(by("workspace").hidden,false);
  assert.equal(ui.seen.length,ui.scripts.length);assert.ok(ui.seen.length>0);
  assert.ok(!JSON.stringify(st.local).includes("fictional-secret-001"));
  const vault=ui.scope.ZetaPrivacyVault;
  await vault.area.set({"zetaCharacter.workingDraft.v1":{schemaVersion:1,body:"saved"}});
  by("withdraw").fire();by("cancel").fire();assert.ok(st.local.zcaConsentV1);
  by("withdraw").fire();by("proceed").fire();await ui.wait();
  assert.equal(ui.reloaded(),true);assert.equal(by("workspace").hidden,true);
  assert.equal(st.local.zcaConsentV1,undefined);assert.deepEqual(st.memory,{});
  assert.equal(st.local["zetaCharacter.workingDraft.v1"].vault,1);
});
test("locked page rejects invalid password and supports selective reset without revealing drafts",async()=>{
  const st=session();st.local.unrelated="keep";st.local.zcaConsentV1=true;
  const init=mount("popup",st);await init.wait();
  await init.scope.ZetaPrivacyVault.setup("fictional-secret-002");await init.wait();
  await init.scope.ZetaPrivacyVault.lock();
  const ui=mount("options",st), {by}=ui;await ui.wait();
  assert.equal(by("locked-actions").hidden,false);assert.equal(by("confirm-wrap").hidden,true);
  by("pass").value="wrong-password";by("form").fire("submit");await ui.wait();
  assert.ok(by("status").textContent.length>0);assert.deepEqual(ui.seen,[]);
  by("erase").fire();assert.ok(st.local.zcaVaultV1);
  by("proceed").fire();await ui.wait();
  assert.deepEqual(st.local,{unrelated:"keep"});assert.equal(by("notice").hidden,false);
  assert.deepEqual(ui.seen,[]);
});
test("session lock covers other open extension pages and the correct passphrase restores access",async()=>{
  const st=session();st.local.zcaConsentV1=true;
  const first=mount("popup",st);await first.wait();
  await first.scope.ZetaPrivacyVault.setup("fictional-secret-003");await first.wait();
  const other=mount("options",st);await other.wait();
  assert.equal(other.by("workspace").hidden,false);
  first.by("lock").fire();first.by("proceed").fire();await first.wait();
  assert.ok(other.reloaded());assert.ok(other.by("workspace").hidden);
  const next=mount("popup",st);await next.wait();assert.deepEqual(next.seen,[]);
  next.by("pass").value="fictional-secret-003";next.by("form").fire("submit"); await next.wait();
  assert.equal(next.by("workspace").hidden,false);
});

const slot = "zetaCharacter.workingDraft.v1";
const sample = { schemaVersion: 1, snapshot: { design: { responseText: "local AI fixture" }, fields: { target: "draft fixture" } } };
for (const name of ["popup", "options"]) {
  test(name + " issues a one-time code and resets to eight characters without touching the draft", async () => {
    const st = session(); st.local.zcaConsentV1 = true;
    const setup = mount(name, st); await setup.wait();
    assert.match(setup.by("intro").textContent, /8자/);
    assert.equal(setup.by("forgot").hidden, true);
    const vault = setup.scope.ZetaPrivacyVault;
    await vault.setup("previous-password"); await setup.wait();
    await vault.area.set({ [slot]: sample });
    const by = setup.by;
    assert.equal(by("issue").hidden, false);
    by("controls").open = true;
    by("issue").fire();
    by("proof").value = "previous-password";
    by("credential").fire("submit"); await setup.wait();
    const code = by("code").textContent;
    assert.match(code, /^(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/);
    assert.equal(by("proof").value, "");
    assert.equal(by("code-box").hidden, false);
    // Delivery after storage.set resolves must not hide our own new code.
    await st.storage.local.set({ zcaVaultV1: st.local.zcaVaultV1 });
    assert.equal(by("code").textContent, code);
    by("close-tools").fire();
    assert.equal(by("code").textContent, "");
    assert.equal(by("code-box").hidden, true);
    await vault.lock();
    const locked = mount(name, st); await locked.wait();
    const el = locked.by;
    assert.equal(el("forgot").hidden, false);
    el("forgot").fire(); await locked.wait();
    assert.equal(el("credential").hidden, false);
    assert.equal(el("reset-box").hidden, true);
    assert.equal(el("save-key").textContent, "암호 재설정");
    el("proof").value = code;
    el("new").value = "abcdefgh"; el("again").value = "mismatch";
    el("credential").fire("submit"); await locked.wait();
    assert.match(el("status").textContent, /일치하지/);
    el("again").value = "abcdefgh"; el("proof").value = "not-a-code";
    el("credential").fire("submit"); await locked.wait();
    assert.match(el("status").textContent, /복구 코드/);
    assert.equal(el("proof").value, "");
    assert.deepEqual(locked.seen, []);
    el("proof").value = code;
    el("new").value = el("again").value = "abcdefgh";
    el("credential").fire("submit"); await locked.wait();
    assert.equal(el("recovery").hidden, true);
    assert.equal(el("form").hidden, false);
    assert.match(el("status").textContent, /새 암호/);
    assert.deepEqual(locked.seen, []);
    el("pass").value = "abcdefgh"; el("form").fire("submit"); await locked.wait();
    assert.equal(el("workspace").hidden, false);
    // Recreate the value in the test realm before strict prototype comparison.
    assert.deepEqual(structuredClone((await vault.area.get(slot))[slot]), sample);
    assert.equal(st.local.zcaVaultV1.recovery, undefined);
  });

  test(name + " forgot without a code permits cancellation; destructive reset checks the phrase and reconsents", async () => {
    const st = session(); st.local.zcaConsentV1 = true; st.local.other = "keep";
    const initial = mount(name, st); await initial.wait();
    const vault = initial.scope.ZetaPrivacyVault;
    await vault.setup("old-strong-password"); await initial.wait();
    await vault.area.set({ [slot]: sample }); await vault.lock();
    const before = structuredClone(st.local);
    const ui = mount(name, st), { by } = ui; await ui.wait();
    by("pass").value = "will-clear";
    by("forgot").fire(); await ui.wait();
    assert.equal(by("pass").value, "");
    assert.equal(by("no-code").hidden, false);
    assert.equal(by("credential").hidden, true);
    by("start-reset").fire();
    assert.equal(by("reset-box").hidden, false);
    by("reset-confirm").value = "not confirmed"; by("reset").fire(); await ui.wait();
    assert.match(by("status").textContent, /정확히/);
    by("back").fire(); await ui.wait();
    assert.equal(by("reset-confirm").value, "");
    assert.deepEqual(st.local, before);
    by("forgot").fire(); await ui.wait();
    by("start-reset").fire(); by("reset-confirm").value = "초기화"; by("reset").fire(); await ui.wait();
    assert.deepEqual(st.local, {other:"keep"});
    assert.equal(by("notice").hidden, false);
    assert.equal(by("forgot").hidden, true);
    assert.deepEqual(ui.seen, []);
    by("opt-in").checked=true;
    by("accept").fire(); await ui.wait();
    by("pass").value = by("confirm").value = "1234567";
    by("form").fire("submit"); await ui.wait();
    assert.match(by("status").textContent, /8자/);
    by("pass").value = by("confirm").value = "12345678";
    by("form").fire("submit"); await ui.wait();
    assert.equal(by("workspace").hidden, false);
    assert.equal(st.local[slot], undefined);
  });
}

test("password change waits for a draft save and remains unlocked after a successful retry",async () => {
  const st = session(); st.local.zcaConsentV1 = true;
  const ui = mount("options", st), { by } = ui; await ui.wait();
  const vault = ui.scope.ZetaPrivacyVault;
  await vault.setup("previous-password"); await ui.wait();
  by("controls").open = true;
  by("change").fire();
  const submit = async () => {
    by("proof").value = "previous-password";
    by("new").value = by("again").value = "abcdefgh";
    by("credential").fire("submit"); await ui.wait();
  };
  const before = structuredClone(st.local);
  ui.scope.ZetaCharacterPromptUI = { saveBeforeLock: async () => false };
  await submit();
  assert.match(by("action-status").textContent, /중단/);
  assert.deepEqual(st.local,before);
  ui.scope.ZetaCharacterPromptUI = { saveBeforeLock: async () => { await vault.area.set({ [slot]: sample }); return true; } };
  await submit();
  assert.equal(by("workspace").hidden,false);
  assert.equal(by("credential").hidden,true);
  assert.match(by("action-status").textContent,/변경했습니다/);
  assert.deepEqual(structuredClone((await vault.area.get(slot))[slot]),sample);
  await vault.lock();
  await vault.unlock("abcdefgh");
  assert.deepEqual(structuredClone((await vault.area.get(slot))[slot]),sample);
});

test("reissuing a code in a different window clears the previously displayed code", async () => {
  const st = session(); st.local.zcaConsentV1 = true;
  const ui = mount("options", st); await ui.wait();
  await ui.scope.ZetaPrivacyVault.setup("original-password"); await ui.wait();
  const other = mount("popup", st); await other.wait();
  ui.by("controls").open = true;
  ui.by("issue").fire(); ui.by("proof").value = "original-password";
  ui.by("credential").fire("submit"); await ui.wait();
  assert.ok(ui.by("code").textContent);
  await other.scope.ZetaPrivacyVault.issueRecovery("original-password");
  assert.equal(ui.by("code").textContent, "");
  assert.equal(ui.by("code-box").hidden, true);
  assert.match(ui.by("action-status").textContent, /다른 창/);
});

for (const name of ["popup","options"]) {
  test(name+" auto-opens after consent, toggles both ways and preserves saved AI content",async()=>{
    const st=session();
    const ui=mount(name,st), {by}=ui; await ui.wait();
    assert.equal(by("choice").hidden,false);
    assert.equal(by("opt-in").checked,false);
    assert.equal(st.keys.size,0);
    by("accept").fire();await ui.wait();
    assert.equal(by("workspace").hidden,false);
    assert.equal(by("lock").hidden,true);
    assert.equal(by("enable").hidden,false);
    assert.equal(st.keys.size,1);
    const vault=ui.scope.ZetaPrivacyVault;
    await vault.area.set({[slot]:sample});
    const page=mount(name,st); await page.wait();
    assert.equal(page.by("workspace").hidden,false);
    by("controls").open=true;
    by("enable").fire();
    assert.equal(by("proof").disabled,true);
    by("new").value=by("again").value="valid123";
    by("credential").fire("submit"); await ui.wait();
    assert.equal(by("lock").hidden,false);
    assert.equal(page.by("disable").hidden,false);
    assert.equal(st.keys.size,0);
    by("disable").fire();
    assert.equal(by("proof").disabled,false);
    assert.equal(by("new").disabled,true);
    by("proof").value="invalid123";by("credential").fire("submit");await ui.wait();
    assert.match(by("action-status").textContent,/일치하지/);
    assert.equal(st.keys.size,0);
    by("proof").value="valid123";by("credential").fire("submit");await ui.wait();
    assert.equal(by("enable").hidden,false);
    assert.equal(page.by("lock").hidden,true);
    assert.equal(page.reloaded(),false);
    await st.storage.session.remove(Object.keys(st.memory));
    const reopened=mount(name,st);await reopened.wait();
    assert.equal(reopened.by("workspace").hidden,false);
    assert.deepEqual(structuredClone((await reopened.scope.ZetaPrivacyVault.area.get(slot))[slot]),sample);
    reopened.by("withdraw").fire();reopened.by("proceed").fire();await reopened.wait();
    assert.equal(by("workspace").hidden,true);
    assert.equal(st.keys.size,1);
    const consent=mount(name,st); await consent.wait();
    assert.equal(consent.by("choice").hidden,true);
    assert.match(consent.by("existing").textContent,/암호 없이/);
    consent.by("accept").fire();await consent.wait();
    assert.equal(consent.by("workspace").hidden,false);
    consent.by("erase").fire();consent.by("proceed").fire();await consent.wait();
    assert.equal(st.keys.size,0);
    assert.deepEqual(st.local,{});
  });
}

test("a previously withdrawn password vault cannot silently switch on consent",async()=>{
  const st=session();st.local.zcaConsentV1=true;
  const first=mount("options",st);await first.wait();
  await first.scope.ZetaPrivacyVault.setup("legacy-password");await first.wait();
  await first.scope.ZetaPrivacyVault.withdraw();
  const ui=mount("popup",st);await ui.wait();
  assert.equal(ui.by("choice").hidden,true);
  ui.by("accept").fire();await ui.wait();
  assert.equal(ui.by("skip-panel").hidden,true);
  assert.equal(ui.by("form").hidden,false);
  assert.equal(ui.by("workspace").hidden,true);
  assert.equal(st.keys.size,0);
});

test("device key loss never shows a new setup form or prompts to recover a password",async()=>{
  const st=session(), ui=mount("options",st);await ui.wait();
  ui.by("accept").fire();await ui.wait();
  st.keys.clear();
  const blocked=mount("popup",st);await blocked.wait();
  assert.match(blocked.by("status").textContent,/키를 확인/);
  for(const id of ["workspace","form","forgot","skip-panel"]) assert.equal(blocked.by(id).hidden,true);
  assert.equal(blocked.by("controls").hidden,false);
});
