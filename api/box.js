// /api/box?action=list|submit|delete|traycount
// 单箱入库：与 App 单箱入库同一口径（一箱多 SN，箱号必填，每 SN 一行，
// 数量 = 本箱 SN 个数；箱号去重计箱数）。数据与 /inbound 共用 inbound_records 表，
// 另加 box_code / second_material_code 两列（不存在时自动 ALTER 补上）。
// 前端 URL（/api/box/list 等）由 vercel.json 重写为 /api/box?action=:action。

const { tursoPipeline, tursoErr, tursoConfigured, cellValue } = require("../lib/turso");
const { normalizeBoxInput } = require("../lib/validate");
const { authUser } = require("../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../lib/http");

const INBOUND_TABLE =
  "CREATE TABLE IF NOT EXISTS inbound_records (" +
  "serial_number TEXT PRIMARY KEY, material_code TEXT NOT NULL, " +
  "production_date TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 1, " +
  "ean69 TEXT NOT NULL DEFAULT '', tray_code TEXT NOT NULL, " +
  "model TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0)";

// 列不存在时补上；已存在报 duplicate column 时忽略（幂等）。
async function ensureBoxColumns() {
  const results = await tursoPipeline([
    { type: "execute", stmt: { sql: INBOUND_TABLE, args: [] } },
    { type: "execute", stmt: { sql: "ALTER TABLE inbound_records ADD COLUMN box_code TEXT NOT NULL DEFAULT ''", args: [] } },
    { type: "execute", stmt: { sql: "ALTER TABLE inbound_records ADD COLUMN second_material_code TEXT NOT NULL DEFAULT ''", args: [] } },
  ]);
  for (let i = 1; i < results.length; i++) {
    const err = tursoErr(results, i);
    if (err && !/duplicate column/i.test(err)) return err;
  }
  return null;
}

// GET /api/box/list → 最近整箱（按箱号分组，20 箱内，倒序）。
async function handleList(req, res) {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const colErr = await ensureBoxColumns();
  if (colErr) return fail(res, 500, "补列失败：" + colErr);
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT box_code, material_code, production_date, tray_code, model, COUNT(*) AS sn_count, MAX(created_at) AS created FROM inbound_records WHERE box_code != '' GROUP BY box_code ORDER BY created DESC LIMIT 20",
        args: [],
      },
    },
  ]);
  const r = results[0];
  if (!r || r.type !== "ok") {
    if (/no such table/i.test(r?.error?.message || "")) return ok(res, { boxes: [] });
    return fail(res, 500, r?.error?.message || "查询失败");
  }
  const rows = r.response?.result?.rows || [];
  const boxes = rows.map((row) => {
    const v = (i) => cellValue(row[i]);
    return {
      box: v(0),
      material: v(1),
      date: v(2),
      tray: v(3),
      model: v(4),
      sn_count: Number(v(5)) || 0,
      created: v(6),
    };
  });
  return ok(res, { boxes });
}

// POST /api/box/submit { tray, material, secondMaterial?, box, date?, ean69?, model?, sns[] }
// 与 App 单箱入库同一口径：托盘/物料/箱号必填；每 SN 一行，数量 = 本箱 SN 个数；SN 去重。
async function handleSubmit(req, res) {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const checked = normalizeBoxInput(body);
  if (checked.error) return fail(res, 400, checked.error);
  const row = checked.row;
  const now = Date.now();
  const qty = row.sns.length;
  const colErr = await ensureBoxColumns();
  if (colErr) return fail(res, 500, "补列失败：" + colErr);
  const reqs = row.sns.map((sn) => ({
    type: "execute",
    stmt: {
      sql: "INSERT OR REPLACE INTO inbound_records (serial_number, material_code, production_date, quantity, ean69, tray_code, model, box_code, second_material_code, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      args: [
        { type: "text", value: sn },
        { type: "text", value: row.material },
        { type: "text", value: row.date },
        { type: "integer", value: String(qty) },
        { type: "text", value: row.ean69 },
        { type: "text", value: row.tray },
        { type: "text", value: row.model },
        { type: "text", value: row.box },
        { type: "text", value: row.secondMaterial },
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
    box: row.box,
    date: row.date,
    ean69: row.ean69,
    model: row.model,
  });
}

// POST /api/box/delete { box } → 删除整箱（该箱号的全部 SN 行）。
async function handleDelete(req, res) {
  if (req.method !== "POST") return fail(res, 405, "仅支持 POST");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const body = await readJsonBody(req);
  const box = String(body.box || "").trim();
  if (!box) return fail(res, 400, "删除参数不完整");
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "DELETE FROM inbound_records WHERE box_code = ?",
        args: [{ type: "text", value: box }],
      },
    },
  ]);
  const err = tursoErr(results, 0);
  if (err) return fail(res, 500, "删除失败：" + err);
  return ok(res, {});
}

// GET /api/box/traycount?tray=… → 当前托盘已存箱数（箱号去重）+ 已存 SN 数。
async function handleTraycount(req, res) {
  if (req.method !== "GET") return fail(res, 405, "仅支持 GET");
  if (!authUser(req)) return fail(res, 401, "未登录");
  if (!tursoConfigured()) return fail(res, 500, "未配置远程库");
  const tray = String((req.query || {}).tray || "").trim();
  if (!tray) return ok(res, { box_count: 0, sn_count: 0 });
  const colErr = await ensureBoxColumns();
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
  const m = String(url || "").split("?")[0].match(/\/api\/box\/([a-z0-9_-]+)/i);
  return m ? m[1] : "";
}

module.exports = withHandler(async (req, res) => {
  const action = String((req.query || {}).action || "").trim() || actionFromUrl(req.url);
  switch (action) {
    case "list": return handleList(req, res);
    case "submit": return handleSubmit(req, res);
    case "delete": return handleDelete(req, res);
    case "traycount": return handleTraycount(req, res);
    default: return fail(res, 404, "未知的 box 操作");
  }
});
