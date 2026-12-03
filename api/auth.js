// /api/auth?action=register|login|logout|me
// 原 api/auth/*.js 四个函数合并：Hobby 计划每部署最多 12 个函数。
// 前端 URL 不变（/api/auth/login 等），vercel.json 把 /api/auth/:action 重写为 /api/auth?action=:action。
// 各操作的逻辑与原文件完全一致，只改了路由层。

const { tursoPipeline, tursoErr, tursoConfigured, cellValue } = require("../lib/turso");
const {
  ensureUsersTable,
  verifyPassword,
  hashPassword,
  setSessionCookie,
  clearSessionCookie,
  validUsername,
  authUser,
} = require("../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../lib/http");

// POST /api/auth/register { username, password } → 注册并自动登录。
// 用户名 3-20 位（字母数字下划线），口令至少 6 位。开放注册（以后可收紧）。
async function handleRegister(req, res) {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  if (!process.env.SESSION_SECRET) return fail(res, 500, "未配置 SESSION_SECRET");
  const body = await readJsonBody(req);
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!validUsername(username)) return fail(res, 400, "用户名须为 3-20 位字母、数字或下划线");
  if (password.length < 6) return fail(res, 400, "口令至少 6 位");
  await ensureUsersTable();
  const now = Date.now();
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)",
        args: [
          { type: "text", value: username },
          { type: "text", value: hashPassword(password) },
          { type: "integer", value: String(now) },
        ],
      },
    },
  ]);
  const err = tursoErr(results, 0);
  if (err) {
    if (/UNIQUE constraint failed/i.test(err)) return fail(res, 409, "用户名已被注册");
    return fail(res, 500, "注册失败：" + err);
  }
  const found = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT id FROM users WHERE username = ? LIMIT 1",
        args: [{ type: "text", value: username }],
      },
    },
  ]);
  const id = Number(cellValue(found[0]?.response?.result?.rows?.[0]?.[0])) || 0;
  setSessionCookie(res, { id, username });
  return ok(res, { username });
}

// POST /api/auth/login { username, password } → 登录（口令错也只回通用提示）。
async function handleLogin(req, res) {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  if (!process.env.SESSION_SECRET) return fail(res, 500, "未配置 SESSION_SECRET");
  const body = await readJsonBody(req);
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!username || !password) return fail(res, 400, "请填写用户名和口令");
  await ensureUsersTable();
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT id, password_hash FROM users WHERE username = ? LIMIT 1",
        args: [{ type: "text", value: username }],
      },
    },
  ]);
  const row = results[0]?.response?.result?.rows?.[0];
  const id = Number(cellValue(row?.[0])) || 0;
  const hash = cellValue(row?.[1]);
  if (!row || !id || !verifyPassword(password, hash)) {
    return fail(res, 401, "用户名或密码不对");
  }
  setSessionCookie(res, { id, username });
  return ok(res, { username });
}

// GET /api/auth/logout → 清会话 Cookie，回登录页。
async function handleLogout(req, res) {
  clearSessionCookie(res);
  res.status(303);
  res.setHeader("location", "/login.html");
  res.setHeader("cache-control", "no-store");
  res.send("");
}

// GET /api/auth/me → 当前登录用户（未登录 401，前端据此跳登录页）。
async function handleMe(req, res) {
  const user = authUser(req);
  if (!user) return fail(res, 401, "未登录");
  return ok(res, { username: user.username });
}

function actionFromUrl(url) {
  const m = String(url || "").split("?")[0].match(/\/api\/auth\/([a-z0-9_-]+)/i);
  return m ? m[1] : "";
}

module.exports = withHandler(async (req, res) => {
  const action = String((req.query || {}).action || "").trim() || actionFromUrl(req.url);
  switch (action) {
    case "register": return handleRegister(req, res);
    case "login": return handleLogin(req, res);
    case "logout": return handleLogout(req, res);
    case "me": return handleMe(req, res);
    default: return fail(res, 404, "未知的 auth 操作");
  }
});
