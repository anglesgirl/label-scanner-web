// POST /api/inbound/delete { sn } → 按序列号删除一行入库记录。

const { tursoPipeline, tursoErr, tursoConfigured } = require("../../lib/turso");
const { authUser } = require("../../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const sn = String(body.sn || "").trim();
  if (!sn) return fail(res, 400, "删除参数不完整");
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "DELETE FROM inbound_records WHERE serial_number = ?",
        args: [{ type: "text", value: sn }],
      },
    },
  ]);
  const err = tursoErr(results, 0);
  if (err) return fail(res, 500, "删除失败：" + err);
  return ok(res, {});
});
