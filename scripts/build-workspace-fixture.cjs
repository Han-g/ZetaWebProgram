"use strict";
const fs = require("node:fs"), path = require("node:path");
const root = path.resolve(__dirname, "..");
// Static UI fixture only. Privacy and vault startup have dedicated tests.
const input = fs.readFileSync(path.join(root, "extension/options.html"), "utf8")
  .replace(/<div id="privacy-gate"[\s\S]*?<main class="page" id="privacy-workspace" hidden>/, '<main class="page">')
  .replace('<link rel="stylesheet" href="privacy.css">','')
  .replace('<template id="private-scripts">', '')
  .replace(/<\/template>[\s\S]*?<\/body>/, '</body>');
const banner = `<aside style="max-width:1024px;margin:20px auto;padding:18px;border:2px solid #446450;border-radius:12px;background:#122c23;color:#d1fae5">
  <h1 style="font-size:22px">작업 탭 · 초안 · 이미지 · 복사 통합 테스트</h1>
  <p>실제 화면과 컨트롤러를 실행합니다. 테스트 그림과 임시 저장소, 모의 클립보드만 사용합니다.</p>
  <p id="workspace-fixture-summary" role="status">실행 중…</p>
  <ol id="workspace-fixture-results"></ol>
</aside>`;
let html = input.replace(/href="options\.css"/, 'href="../extension/options.css"')
  .replace(/<title>[\s\S]*?<\/title>/, "<title>작업 탭 통합 테스트 · 실행 중</title>")
  .replace("<body>", `<body>\n${banner}`)
  .replace(/<script src="([^"]+)"/g, '<script src="../extension/$1"');
html = html.replace(/(<script src="\.\.\/extension\/[^\"]+")/, '<script src="workspace-fixture.browser.js"></script>\n  $1')
  .replace('<script src="../extension/src/profile-image-loader.js"></script>', '<script src="../extension/src/profile-image-loader.js"></script>\n  <script src="workspace-fixture.browser.js" data-phase="loader"></script>');
fs.writeFileSync(path.join(root, "tests/workspace-fixture.html"), html);
console.log("Built tests/workspace-fixture.html from extension/options.html");
