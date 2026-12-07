"use strict";
// Rebuild from the real popup so browser checks cannot silently use a stale copy.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const input = fs.readFileSync(path.join(root, "extension/popup.html"), "utf8");
const dependencies = ["core", "memory-core", "memory-overview-core", "memory-store", "memory-overview-service"]
  .map(name => `<script src="../extension/src/${name}.js"></script>`).join("\n  ");
const html = input.replace(/((?:src|href)=")(?!(?:https?:|\/))([^"]+\.(?:js|css))"/g, '$1../extension/$2"')
  .replace('<script src="../extension/popup.js"></script>', `${dependencies}\n  <script src="memory-overview-fixture.browser.js"></script>\n  <script src="../extension/popup.js"></script>`)
  .replace("<body>", '<body>\n  <p id="fixture-status" role="status" style="padding:8px;background:#143b2d;border-radius:8px;color:#bbf7d0">오프라인 팝업 테스트 준비 중</p>');
fs.writeFileSync(path.join(root, "tests/memory-overview-fixture.html"), html);
console.log("Built tests/memory-overview-fixture.html from extension/popup.html");
