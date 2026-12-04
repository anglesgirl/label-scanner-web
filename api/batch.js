// /api/batch?action=list|submit|delete|traycount
// 批量清单入库：与 App ListBatchInboundActivity 同一口径（三段式：托盘 → 表头
// 物料/日期 → 多页集成码清单；每集成码一条记录，共用同一组物料+生产日期，
// 数量 = 1）。数据与 /inbound、/box 共用 inbound_records 表；提交批次用
// batch_code 列标识（不存在时自动 ALTER 补上，幂等；与 /box 的 box_code 同一路子）。
// 前端 URL（/api/batch/list 等）由 vercel.json 重写为 /api/batch?action=:action。

const { tursoPipeline, tursoErr, tursoConfigured, cellValue } = require("../lib/turso");
const { normalizeBatchInput } = require("../lib/validate");
const { authUser } = require("../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../lib/http");

const INBOUND_TABLE =
  "CREATE TABLE IF NOT EXISTS inbound_records (" +
  "serial_number TEXT PRIMARY KEY, material_code TEXT NOT NULL, " +
  "production_date TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 1, " +
  "ean69 TEXT NOT NULL DEFAULT '', tray_code TEXT NOT NULL, " +
  "model TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0)";

// 列不存在时补上；已存在报 duplicate column 时忽略（幂等）。
// box_code 也一并补：traycount 要按箱号去重计箱数，/box 未建过表时这里会补上。
async function ensureBatchColumns() {
  const results = await tursoPipeline([
    { type: "execute", stmt: { sql: INBOUND_TABLE, args: [] } },
    { type: "execute", stmt: { sql: "ALTER TABLE inbound_records ADD COLUMN batch_code TEXT NOT NULL DEFAULT ''", args: [] } },
    { type: "execute", stmt: { sql: "ALTER TABLE inbound_records ADD COLUMN box_code TEXT NOT NULL DEFAULT ''", args: [] } },
  ]);
  for (let i = 1; i < results.length; i++) {
    const err = tursoErr(results, i);
    if (err && !/duplicate column/i.test(err)) return err;
  }
  return null;
}

// GET /api/batch/list → 最近提交批次（按 batch_code 分组，20 批内，倒序）。
async function handleList(req, res) {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const colErr = await ensureBatchColumns();
  if (colErr) return fail(res, 500, "补列失败：" + colErr);
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT batch_code, tray_code, material_code, production_date, COUNT(*) AS code_count, MAX(created_at) AS created FROM inbound_records WHERE batch_code != '' GROUP BY batch_code ORDER BY created DESC LIMIT 20",
        args: [],
      },
    },
  ]);
  const r = results[0];
  if (!r || r.type !== "ok") {
    if (/no such table/i.test(r?.error?.message || "")) return ok(res, { batches: [] });
    return fail(res, 500, r?.error?.message || "查询失败");
  }
  const rows = r.response?.result?.rows || [];
  const batches = rows.map((row) => {
    const v = (i) => cellValue(row[i]);
    return {
      batch: v(0),
      tray: v(1),
      material: v(2),
      date: v(3),
      code_count: Number(v(4)) || 0,
      created: v(5),
    };
  });
  return ok(res, { batches });
}

// POST /api/batch/submit { tray, material, date?, codes[] }
// 与 App 批量清单入库同一口径：托盘/物料必填；每集成码一行，数量 = 1，
// 集成码去重；整批共用同一 batch_code 与 created_at（即提交批次）。
async function handleSubmit(req, res) {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const checked = normalizeBatchInput(body);
  if (checked.error) return fail(res, 400, checked.error);
  const row = checked.row;
  const now = Date.now();
  const batchCode = String(now);
  const colErr = await ensureBatchColumns();
  if (colErr) return fail(res, 500, "补列失败：" + colErr);
  const reqs = row.codes.map((code) => ({
    type: "execute",
    stmt: {
      sql: "INSERT OR REPLACE INTO inbound_records (serial_number, material_code, production_date, quantity, ean69, tray_code, model, batch_code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      args: [
        { type: "text", value: code },
        { type: "text", value: row.material },
        { type: "text", value: row.date },
        { type: "integer", value: "1" },
        { type: "text", value: "" },
        { type: "text", value: row.tray },
        { type: "text", value: "" },
        { type: "text", value: batchCode },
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
    count: row.codes.length,
    batch: batchCode,
    tray: row.tray,
    material: row.material,
    date: row.date,
    created: now,
  });
}

// POST /api/batch/delete { batch } → 删除整批（该 batch_code 的全部集成码行）。
async function handleDelete(req, res) {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const batch = String(body.batch || "").trim();
  if (!batch) return fail(res, 400, "删除参数不完整");
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "DELETE FROM inbound_records WHERE batch_code = ?",
        args: [{ type: "text", value: batch }],
      },
    },
  ]);
  const err = tursoErr(results, 0);
  if (err) return fail(res, 500, "删除失败：" + err);
  return ok(res, {});
}

// GET /api/batch/traycount?tray=… → 当前托盘已存箱数（箱号去重）+ 已存 SN 数
// （含单箱入库与批量清单入库；与 App 托盘计数同一口径）。
async function handleTraycount(req, res) {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const tray = String((req.query || {}).tray || "").trim();
  if (!tray) return ok(res, { box_count: 0, sn_count: 0 });
  const colErr = await ensureBatchColumns();
  if (colErr) return fail(res, 500, "补列失败：" + colErr);
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT COUNT(DISTINCT box_code) FROM inbound_records WHERE tray_code = ? AND box_code != ''",
        args: [{ type: "text", value: tray }],
      },
    },
    {
      type: "execute",
      stmt: {
        sql: "SELECT COUNT(*) FROM inbound_records WHERE tray_code = ?",
        args: [{ type: "text", value: tray }],
      },
    },
  ]);
  for (let i = 0; i < results.length; i++) {
    const err = tursoErr(results, i);
    if (err) return fail(res, 500, err);
  }
  const boxCount = Number(results[0].response?.result?.rows?.[0]?.[0]?.value ?? 0) || 0;
  const snCount = Number(results[1].response?.result?.rows?.[0]?.[0]?.value ?? 0) || 0;
  return ok(res, { box_count: boxCount, sn_count: snCount });
}

function actionFromUrl(url) {
  const m = String(url || "").split("?")[0].match(/\/api\/batch\/([a-z0-9_-]+)/i);
  return m ? m[1] : "";
}

module.exports = withHandler(async (req, res) => {
  const action = String((req.query || {}).action || "").trim() || actionFromUrl(req.url);
  switch (action) {
    case "list": return handleList(req, res);
    case "submit": return handleSubmit(req, res);
    case "delete": return handleDelete(req, res);
    case "traycount": return handleTraycount(req, res);
    default: return fail(res, 404, "未知的 batch 操作");
  }
});
