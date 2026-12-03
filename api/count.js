// /api/count?action=list|submit|delete
// 原 api/count/*.js 三个函数合并：Hobby 计划每部署最多 12 个函数。
// 前端 URL 不变（/api/count/list 等），vercel.json 把 /api/count/:action 重写为 /api/count?action=:action。
// 各操作的逻辑与原文件完全一致，只改了路由层。

const { tursoPipeline, tursoErr, tursoConfigured, cellValue, queryCounts } = require("../lib/turso");
const { normalizeCountInput } = require("../lib/validate");
const { authUser } = require("../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../lib/http");

const COUNT_TABLE =
  "CREATE TABLE IF NOT EXISTS count_records (" +
  "tray_code TEXT NOT NULL, material_code TEXT NOT NULL, label_date TEXT NOT NULL, " +
  "quantity INTEGER NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, " +
  "model TEXT NOT NULL DEFAULT '', " +
  "PRIMARY KEY (tray_code, material_code, label_date))";

// GET /api/count/list → 最近清点（50 条内，倒序）。
async function handleList(req, res) {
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
}

// POST /api/count/submit { tray, material, model?, date?, quantity }
// 与 App 端 CountStore.saveCount 同一口径：托盘必填；物料 10 位补 01；
// 日期空记 19000101；数量须大于 0。同一（托盘，物料，日期）重复记数会覆盖数量。
async function handleSubmit(req, res) {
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
}

// POST /api/count/delete { tray, material, date } → 删除一行清点。
// 同步一致性与旧版相同：删的是 Turso 里的行；App 下次同步拉取时，
// 本地未改过、远程已无的行会一并删掉，不会再推回来。
async function handleDelete(req, res) {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const tray = String(body.tray || "").trim();
  const material = String(body.material || "").trim();
  const date = String(body.date || "").trim();
  if (!tray || !material || !date) return fail(res, 400, "删除参数不完整");
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "DELETE FROM count_records WHERE tray_code = ? AND material_code = ? AND label_date = ?",
        args: [
          { type: "text", value: tray },
          { type: "text", value: material },
          { type: "text", value: date },
        ],
      },
    },
  ]);
  const err = tursoErr(results, 0);
  if (err) return fail(res, 500, "删除失败：" + err);
  return ok(res, {});
}

function actionFromUrl(url) {
  const m = String(url || "").split("?")[0].match(/\/api\/count\/([a-z0-9_-]+)/i);
  return m ? m[1] : "";
}

module.exports = withHandler(async (req, res) => {
  const action = String((req.query || {}).action || "").trim() || actionFromUrl(req.url);
  switch (action) {
    case "list": return handleList(req, res);
    case "submit": return handleSubmit(req, res);
    case "delete": return handleDelete(req, res);
    default: return fail(res, 404, "未知的 count 操作");
  }
});
