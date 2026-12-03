// GET /api/inbound/list → 最近入库（50 条内，倒序）。

const { tursoPipeline, cellValue, tursoConfigured } = require("../../lib/turso");
const { authUser } = require("../../lib/auth");
const { ok, fail, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT serial_number, material_code, production_date, quantity, ean69, tray_code, model, created_at FROM inbound_records ORDER BY created_at DESC LIMIT 50",
        args: [],
      },
    },
  ]);
  const r = results[0];
  if (!r || r.type !== "ok") {
    if (/no such table/i.test(r?.error?.message || "")) return ok(res, { records: [] });
    return fail(res, 500, r?.error?.message || "查询失败");
  }
  // 注意：pipeline 响应里列元数据叫 cols（不是 columns），且行是按 SELECT 顺序的数组，
  // 这里直接按位置取（与 count/list 同一路子）。旧版 ledger-view 用 .columns 查名字，
  // 实际拿到的是空数组，最近入库表会显示空行——这里已修正。
  const rows = r.response?.result?.rows || [];
  const records = rows.map((row) => {
    const v = (i) => cellValue(row[i]);
    return {
      sn: v(0),
      material: v(1),
      date: v(2),
      qty: v(3),
      ean69: v(4),
      tray: v(5),
      model: v(6),
      created: v(7),
    };
  });
  return ok(res, { records });
});
