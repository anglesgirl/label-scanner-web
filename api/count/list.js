// GET /api/count/list → 最近清点（50 条内，倒序）。

const { tursoPipeline, cellValue, queryCounts, tursoConfigured } = require("../../lib/turso");
const { authUser } = require("../../lib/auth");
const { ok, fail, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const { rows, error } = await queryCounts(true);
  if (error && !/no such table/i.test(error)) return fail(res, 500, error);
  const counts = (rows || []).slice(0, 50).map((r) => ({
    tray: cellValue(r[0]),
    material: cellValue(r[1]),
    date: cellValue(r[2]),
    quantity: Number(cellValue(r[3])) || 0,
    created: cellValue(r[4]),
    model: cellValue(r[5]),
  }));
  return ok(res, { counts });
});
