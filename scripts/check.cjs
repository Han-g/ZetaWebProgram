"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const extension = path.join(root, "extension");
const manifest = JSON.parse(fs.readFileSync(path.join(extension, "manifest.json"), "utf8"));
const required = [manifest.background.service_worker, manifest.action.default_popup, manifest.options_ui.page, ...manifest.content_scripts.flatMap(entry => entry.js)];
for (const file of required) if (!fs.existsSync(path.join(extension, file))) throw new Error(`Missing manifest file: ${file}`);
for (const page of [manifest.action.default_popup, manifest.options_ui.page]) {
  const html = fs.readFileSync(path.join(extension, page), "utf8");
  for (const match of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)) {
    if (!fs.existsSync(path.resolve(extension, path.dirname(page), match[1]))) throw new Error(`Missing page asset: ${match[1]}`);
  }
}
function walk(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? walk(path.join(folder, entry.name)) : [path.join(folder, entry.name)]);
}
const scripts = ["extension", "scripts", "demo", "tests"].flatMap(folder => walk(path.join(root, folder))).filter(file => /\.(js|cjs)$/.test(file));
for (const file of scripts) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) { process.stderr.write(result.stderr); process.exit(1); }
}
console.log(`Manifest references and syntax OK (${scripts.length} scripts).`);
