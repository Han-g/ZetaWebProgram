"use strict";
// Use the shipped options markup so offline checks cannot drift from the real UI.
const fs = require("node:fs"), path = require("node:path");
const root = path.resolve(__dirname, "..");
// Static UI fixture only. Privacy and vault startup have dedicated tests.
const input = fs.readFileSync(path.join(root, "extension/options.html"), "utf8")
  .replace(/<div id="privacy-gate"[\s\S]*?<main class="page" id="privacy-workspace" hidden>/, '<main class="page">')
  .replace('<link rel="stylesheet" href="privacy.css">','')
  .replace('<template id="private-scripts">', '')
  .replace(/<\/template>[\s\S]*?<\/body>/, '</body>');
const dependencies = ["character-prompt-core", "character-recommendation-core", "character-text-cleanup", "character-profile-template", "character-lorebooks", "character-design-core", "character-profile-core", "character-prompt-export-core", "character-context-store", "character-traits-core"]
  .map(name => `<script src="../extension/src/${name}.js"></script>`).join("\n  ");
const banner = `<aside id="design-fixture-banner" style="max-width:1024px;margin:24px auto;padding:20px;border:1px solid #446450;border-radius:12px;background:#122c23;color:#d1fae5">
  <h1 style="font-size:23px">캐릭터 설계 → 이미지 요청문 통합 테스트</h1>
  <p>실제 설정 화면과 모듈에 가짜 세계관·추천 응답을 연결합니다. 사용자 대화·저장소를 사용하지 않으며 외부 AI를 호출하지 않습니다.</p>
  <p id="design-fixture-summary" role="status">실행 중…</p>
  <ol id="design-fixture-results"></ol>
</aside>`;
const html = input.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
  .replace(/href="options\.css"/, 'href="../extension/options.css"')
  .replace(/<title>[\s\S]*?<\/title>/, "<title>캐릭터 설계 통합 테스트 · 실행 중</title>")
  .replace("<body>", `<body>\n${banner}`)
  .replace("</body>", `${dependencies}\n  <script src="character-design-fixture.browser.js"></script>\n  <script src="../extension/src/character-workspace-ui.js"></script>\n  <script src="../extension/src/character-prompt-ui.js"></script>\n</body>`)
  .replace(/[\t ]+$/gm, "");
fs.writeFileSync(path.join(root, "tests/character-design-fixture.html"), html);
console.log("Built tests/character-design-fixture.html from extension/options.html");
