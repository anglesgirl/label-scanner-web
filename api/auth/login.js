// POST /api/auth/login { username, password } → 登录（口令错也只回通用提示）。

const { tursoPipeline, tursoConfigured, cellValue } = require("../../lib/turso");
const { ensureUsersTable, verifyPassword, setSessionCookie } = require("../../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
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
});
