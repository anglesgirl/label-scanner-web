// /api/inbound?action=list|submit|delete|lookup69|traycount
// 原 api/inbound/*.js 五个函数合并：Hobby 计划每部署最多 12 个函数。
// 前端 URL 不变（/api/inbound/list 等），vercel.json 把 /api/inbound/:action 重写为 /api/inbound?action=:action。
// 各操作的逻辑与原文件完全一致，只改了路由层。

const { tursoPipeline, tursoErr, tursoConfigured, cellValue } = require("../lib/turso");
const { normalizeInboundInput } = require("../lib/validate");
const { authUser } = require("../lib/auth");
const { ok, fail, readJsonBody, withHandler } = require("../lib/http");

const INBOUND_TABLE =
  "CREATE TABLE IF NOT EXISTS inbound_records (" +
  "serial_number TEXT PRIMARY KEY, material_code TEXT NOT NULL, " +
  "production_date TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 1, " +
  "ean69 TEXT NOT NULL DEFAULT '', tray_code TEXT NOT NULL, " +
  "model TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL DEFAULT 0)";

// GET /api/inbound/list → 最近入库（50 条内，倒序）。
async function handleList(req, res) {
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
}

// POST /api/inbound/submit { tray, material, ean69?, model?, date?, sns[] | sn_list }
// 与 App 单条入库同一口径：托盘必填（整批沿用）；物料 10 位补 01；
// 每 SN 一行，数量 = 本次 SN 个数；SN 去重。
async function handleSubmit(req, res) {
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
}

// POST /api/inbound/delete { sn } → 按序列号删除一行入库记录。
async function handleDelete(req, res) {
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
}

// GET /api/inbound/lookup69?ean=… 或 ?material=…
// 查 Turso ean69_lookup（App 同步的那张表）；未命中回 { found: false }。
async function handleLookup69(req, res) {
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
}

// GET /api/inbound/traycount?tray=… → 当前托盘已存 SN 数。
async function handleTraycount(req, res) {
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
}

function actionFromUrl(url) {
  const m = String(url || "").split("?")[0].match(/\/api\/inbound\/([a-z0-9_-]+)/i);
  return m ? m[1] : "";
}

module.exports = withHandler(async (req, res) => {
  const action = String((req.query || {}).action || "").trim() || actionFromUrl(req.url);
  switch (action) {
    case "list": return handleList(req, res);
    case "submit": return handleSubmit(req, res);
    case "delete": return handleDelete(req, res);
    case "lookup69": return handleLookup69(req, res);
    case "traycount": return handleTraycount(req, res);
    default: return fail(res, 404, "未知的 inbound 操作");
  }
});
