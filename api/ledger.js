// GET /api/ledger → 台账只读数据：{ stocks, movements, counts, countsMissing }。

const { fetchData, friendlyError, tursoConfigured } = require("../lib/turso");
const { authUser } = require("../lib/auth");
const { ok, fail, withHandler } = require("../lib/http");

module.exports = withHandler(async (req, res) => {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  let data;
  try {
    data = await fetchData();
  } catch {
    return fail(res, 500, "远程库连接失败");
  }
  if (data.error) return fail(res, 500, friendlyError(data.error));
  return ok(res, {
    stocks: data.stocks,
    movements: data.movements,
    counts: data.counts,
    countsMissing: data.countsMissing,
  });
});
