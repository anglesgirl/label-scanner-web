// GET /api/export → 下载台账 Excel（库存、流水、清点三个 sheet，与旧版同格式）。

const { fetchData, friendlyError, tursoConfigured } = require("../lib/turso");
const { buildWorkbook } = require("../lib/xlsx");
const { authUser } = require("../lib/auth");
const { fail, withHandler } = require("../lib/http");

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
  const xlsx = buildWorkbook(data.stocks, data.movements, data.counts);
  res.status(200);
  res.setHeader("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("content-disposition", "attachment; filename=\"ledger.xlsx\"; filename*=UTF-8''%E5%8F%B0%E8%B4%A6.xlsx");
  res.setHeader("cache-control", "no-store");
  res.send(Buffer.from(xlsx));
});
