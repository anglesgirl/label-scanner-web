// GET /api/inbound/traycount?tray=… → 当前托盘已存 SN 数。

const { tursoPipeline, tursoConfigured } = require("../../lib/turso");
const { authUser } = require("../../lib/auth");
const { ok, fail, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const tray = String((req.query || {}).tray || "").trim();
  if (!tray) return ok(res, { sn_count: 0 });
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT COUNT(*) AS n FROM inbound_records WHERE tray_code = ?",
        args: [{ type: "text", value: tray }],
      },
    },
  ]);
  const r = results[0];
  if (!r || r.type !== "ok") {
    if (/no such table/i.test(r?.error?.message || "")) return ok(res, { sn_count: 0 });
    return fail(res, 500, r?.error?.message || "查询失败");
  }
  const n = r.response?.result?.rows?.[0]?.[0]?.value ?? 0;
  return ok(res, { sn_count: Number(n) || 0 });
});
