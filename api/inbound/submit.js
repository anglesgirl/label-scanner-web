// POST /api/inbound/submit { tray, material, ean69?, model?, date?, sns[] | sn_list }
// 与 App 单条入库同一口径：托盘必填（整批沿用）；物料 10 位补 01；
// 每 SN 一行，数量 = 本次 SN 个数；SN 去重。

const { tursoPipeline, tursoErr, tursoConfigured } = require("../../lib/turso");
const { normalizeInboundInput } = require("../../lib/validate");
const { authUser } = require("../../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../../lib/http");

const INBOUND_TABLE =
  "CREATE TABLE IF NOT EXISTS inbound_records (" +
  "serial_number TEXT PRIMARY KEY, material_code TEXT NOT NULL, " +
  "production_date TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 1, " +
  "ean69 TEXT NOT NULL DEFAULT '', tray_code TEXT NOT NULL, " +
  "model TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0)";

module.exports = withHandler(async (req, res) => {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const checked = normalizeInboundInput(body);
  if (checked.error) return fail(res, 400, checked.error);
  const row = checked.row;
  const now = Date.now();
  const qty = row.sns.length;
  const mig = await tursoPipeline([
    { type: "execute", stmt: { sql: INBOUND_TABLE, args: [] } },
  ]);
  const createErr = tursoErr(mig, 0);
  if (createErr) return fail(res, 500, "建表失败：" + createErr);
  const reqs = row.sns.map((sn) => ({
    type: "execute",
    stmt: {
      sql: "INSERT OR REPLACE INTO inbound_records (serial_number, material_code, production_date, quantity, ean69, tray_code, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      args: [
        { type: "text", value: sn },
        { type: "text", value: row.material },
        { type: "text", value: row.date },
        { type: "integer", value: String(qty) },
        { type: "text", value: row.ean69 },
        { type: "text", value: row.tray },
        { type: "text", value: row.model },
        { type: "integer", value: String(now) },
      ],
    },
  }));
  const results = await tursoPipeline(reqs);
  for (let i = 0; i < results.length; i++) {
    const err = tursoErr(results, i);
    if (err) return fail(res, 500, "写入失败：" + err);
  }
  return ok(res, {
    count: qty,
    tray: row.tray,
    material: row.material,
    date: row.date,
    ean69: row.ean69,
    model: row.model,
  });
});
