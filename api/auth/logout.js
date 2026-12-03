// GET /api/auth/logout → 清会话 Cookie，回登录页。

const { clearSessionCookie } = require("../../lib/auth");
const { withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  clearSessionCookie(res);
  res.status(303);
  res.setHeader("location", "/login.html");
  res.setHeader("cache-control", "no-store");
  res.send("");
});
