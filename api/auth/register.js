// POST /api/auth/register { username, password } → 注册并自动登录。
// 用户名 3-20 位（字母数字下划线），口令至少 6 位。开放注册（以后可收紧）。

const { tursoPipeline, tursoErr, tursoConfigured, cellValue } = require("../../lib/turso");
const { ensureUsersTable, hashPassword, setSessionCookie, validUsername } = require("../../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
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
});
