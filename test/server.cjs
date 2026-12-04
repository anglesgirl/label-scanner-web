// 本地测试服务器：模拟 Vercel 的行为（public/ 静态托管 + api/ 函数路由 + vercel.json rewrites），
// 不部署、不触发任何线上构建。用法：node test/server.cjs [端口，默认 4173]
// 环境变量从项目根目录 .env.local 读（TURSO_URL / TURSO_TOKEN / SESSION_SECRET）。

const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC = path.join(ROOT, "public");
const API = path.join(ROOT, "api");
const PORT = Number(process.argv[2] || 4173);

// 读 .env.local（不打印值）
const envFile = path.join(ROOT, ".env.local");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) process.env[line.slice(0, i).trim()] ||= line.slice(i + 1).trim();
  }
}
for (const k of ["TURSO_URL", "TURSO_TOKEN", "SESSION_SECRET"]) {
  if (!process.env[k]) console.warn("WARN: missing env", k);
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8" };

const REWRITES = [
  [/^\/count$/, "/count.html"],
  [/^\/inbound$/, "/inbound.html"],
  [/^\/box$/, "/box.html"],
  [/^\/batch$/, "/batch.html"],
  [/^\/export\.xlsx$/, "/api/export"],
];

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function serveStatic(res, filePath) {
  const ext = path.extname(filePath);
  const data = fs.readFileSync(filePath);
  res.statusCode = 200;
  res.setHeader("content-type", MIME[ext] || "application/octet-stream");
  res.setHeader("cache-control", "no-store");
  res.end(data);
}

async function handleApi(req, res, url, pathname) {
  // 模拟 vercel.json 的 API 重写：/api/auth/:action → /api/auth?action=:action
  // （/api/count/:action、/api/inbound/:action 同理；原查询参数保留并合并）。
  let rel = pathname.replace(/^\/api\//, "");
  const query = Object.fromEntries(url.searchParams.entries());
  const m = rel.match(/^(auth|count|inbound|box|batch)\/([a-z0-9_-]+)$/i);
  if (m) {
    if (!query.action) query.action = m[2];
    rel = m[1];
  }
  const file = path.join(API, ...rel.split("/")) + ".js";
  if (!fs.existsSync(file)) {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "no such api: " + pathname }));
    return;
  }
  const handler = require(file);
  // 读 JSON 请求体（Vercel 会自动解析，这里模拟）
  let body;
  if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const text = Buffer.concat(chunks).toString("utf8");
    if (text) { try { body = JSON.parse(text); } catch { body = text; } }
  }
  const vreq = {
    method: req.method,
    headers: req.headers,
    url: req.url,
    query,
    cookies: parseCookies(req.headers.cookie),
    body,
  };
  // Vercel 风格的 res 增强
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify(obj));
    return res;
  };
  res.send = (data) => { res.end(data); return res; };
  res.redirect = (loc) => { res.statusCode = 302; res.setHeader("location", loc); res.end(""); return res; };
  await handler(vreq, res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    let pathname = url.pathname;
    if (pathname === "/") pathname = "/index.html";
    for (const [re, dest] of REWRITES) {
      if (re.test(pathname)) { pathname = dest; break; }
    }
    if (pathname.startsWith("/api/")) {
      await handleApi(req, res, url, pathname);
      return;
    }
    const file = path.join(PUBLIC, ...pathname.split("/").filter(Boolean));
    if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.statusCode = 404;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }
    serveStatic(res, file);
  } catch (e) {
    console.error("harness error", e);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("harness error: " + (e?.message || String(e)));
    }
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("label-scanner-web local harness on http://127.0.0.1:" + PORT);
});
