"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const server = http.createServer((req, res) => {
  try {
    const route = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    if (route === "/" || route === "/demo") { res.writeHead(302, { Location: "/demo/index.html" }); res.end(); return; }
    const relative = route === "/" || route === "/demo" || /^\/rooms\//.test(route) ? "demo/index.html" : route.replace(/^\/+/, "");
    const file = path.resolve(root, relative);
    if (!file.startsWith(root + path.sep) || !["demo" + path.sep, "extension" + path.sep].some(prefix => path.relative(root, file).startsWith(prefix)) || !mime[path.extname(file)]) {
      res.writeHead(404); res.end("Not found"); return;
    }
    fs.readFile(file, (error, content) => {
      if (error) { res.writeHead(404); res.end("Not found"); return; }
      res.writeHead(200, { "Content-Type": mime[path.extname(file)], "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      res.end(content);
    });
  } catch { res.writeHead(400); res.end("Bad request"); }
});
server.on("error", error => { console.error(error.message); process.exitCode = 1; });
server.listen(8765, "127.0.0.1", () => console.log("Demo: http://127.0.0.1:8765/demo (Ctrl+C to stop)"));
