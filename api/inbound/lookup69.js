// GET /api/inbound/lookup69?ean=… 或 ?material=…
// 查 Turso ean69_lookup（App 同步的那张表）；未命中回 { found: false }。

const { tursoPipeline, cellValue, tursoConfigured } = require("../../lib/turso");
const { authUser } = require("../../lib/auth");
const { ok, fail, withHandler } = require("../../lib/http");

module.exports = withHandler(async (req, res) => {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const q = req.query || {};
  const ean = String(q.ean || "").trim();
  const material = String(q.material || "").trim();
  if (!ean && !material) return fail(res, 400, "缺少 ean 或 material 参数");
  const stmt = ean
    ? { sql: "SELECT material_code, material_name FROM ean69_lookup WHERE ean = ? LIMIT 1", args: [{ type: "text", value: ean }] }
    : { sql: "SELECT ean, material_name FROM ean69_lookup WHERE material_code = ? LIMIT 1", args: [{ type: "text", value: material }] };
  const results = await tursoPipeline([{ type: "execute", stmt }]);
  const r = results[0];
  if (!r || r.type !== "ok") return fail(res, 500, r?.error?.message || "查询失败");
  const rows = r.response?.result?.rows || [];
  if (rows.length === 0) return ok(res, { found: false });
  const v = (i) => rows[0][i]?.value ?? "";
  return ok(res, ean
    ? { found: true, material_code: v(0), material_name: v(1) }
    : { found: true, ean: v(0), material_name: v(1) });
});
