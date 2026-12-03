// POST /api/count/submit { tray, material, model?, date?, quantity }
// 与 App 端 CountStore.saveCount 同一口径：托盘必填；物料 10 位补 01；
// 日期空记 19000101；数量须大于 0。同一（托盘，物料，日期）重复记数会覆盖数量。

const { tursoPipeline, tursoErr, tursoConfigured } = require("../../lib/turso");
const { normalizeCountInput } = require("../../lib/validate");
const { authUser } = require("../../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../../lib/http");

const COUNT_TABLE =
  "CREATE TABLE IF NOT EXISTS count_records (" +
  "tray_code TEXT NOT NULL, material_code TEXT NOT NULL, label_date TEXT NOT NULL, " +
  "quantity INTEGER NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, " +
  "model TEXT NOT NULL DEFAULT '', " +
  "PRIMARY KEY (tray_code, material_code, label_date))";

module.exports = withHandler(async (req, res) => {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const checked = normalizeCountInput(body);
  if (checked.error) return fail(res, 400, checked.error);
  const row = checked.row;
  const now = Date.now();
  const mig = await tursoPipeline([
    { type: "execute", stmt: { sql: COUNT_TABLE, args: [] } },
    { type: "execute", stmt: { sql: "ALTER TABLE count_records ADD COLUMN model TEXT NOT NULL DEFAULT ''", args: [] } },
  ]);
  const createErr = tursoErr(mig, 0);
  if (createErr) return fail(res, 500, "建表失败：" + createErr);
  const alterErr = tursoErr(mig, 1);
  if (alterErr && !/duplicate column/i.test(alterErr)) return fail(res, 500, "表结构升级失败：" + alterErr);
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "INSERT OR REPLACE INTO count_records (tray_code, material_code, label_date, quantity, created_at, model) VALUES (?, ?, ?, ?, ?, ?)",
        args: [
          { type: "text", value: row.tray },
          { type: "text", value: row.material },
          { type: "text", value: row.date },
          { type: "integer", value: String(row.quantity) },
          { type: "integer", value: String(now) },
          { type: "text", value: row.model || "" },
        ],
      },
    },
  ]);
  const err = tursoErr(results, 0);
  if (err) return fail(res, 500, "写入失败：" + err);
  return ok(res, { row: { ...row, created: now } });
});
