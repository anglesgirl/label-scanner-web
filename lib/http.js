// API 小工具：JSON 响应 + 请求体读取（Vercel 与本地测试共用同一套）。
// Vercel 会自动解析 JSON 请求体到 req.body；本地 harness 则走流式解析。

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.status(status);
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.send(body);
}

function ok(res, obj) {
  sendJson(res, 200, { ok: true, ...(obj || {}) });
}

function fail(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

// 读 JSON 请求体：Vercel 已解析时直接用 req.body；否则从流里读。
async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body) {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try { return JSON.parse(text); } catch { return {}; }
}

// 统一错误兜底：handler 抛异常时回 500 JSON，不让函数直接挂掉。
function withHandler(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      console.error("api error", e);
      if (!res.headersSent) fail(res, 500, "服务器出错：" + (e?.message || String(e)));
    }
  };
}

module.exports = { sendJson, ok, fail, readJsonBody, withHandler };
