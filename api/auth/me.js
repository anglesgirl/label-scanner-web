// GET /api/auth/me → 当前登录用户（未登录 401，前端据此跳登录页）。

const { authUser } = require("../../lib/auth");
const { ok, fail, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  const user = authUser(req);
  if (!user) return fail(res, 401, "未登录");
  return ok(res, { username: user.username });
});
