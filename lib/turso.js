// Turso HTTP pipeline 访问（与 ledger-view 同一套路，零依赖）。
// 环境变量：TURSO_URL / TURSO_TOKEN（与 App 同一个库）。

function tursoEndpoint() {
  const base = (process.env.TURSO_URL || "").replace(/\/$/, "");
  return base.endsWith("/v2/pipeline") ? base : base + "/v2/pipeline";
}

function tursoConfigured() {
  return !!(process.env.TURSO_URL && process.env.TURSO_TOKEN);
}

// requests: [{ type: "execute", stmt: { sql, args: [{type:"text"|"integer", value}] } }]
// 返回 results 数组（与 pipeline 响应一致）。
async function tursoPipeline(requests) {
  const res = await fetch(tursoEndpoint(), {
    method: "POST",
    headers: {
      authorization: "Bearer " + process.env.TURSO_TOKEN,
      "content-type": "application/json",
    },
    body: JSON.stringify({ requests }),
  });
  const data = await res.json();
  return data?.results || [];
}

function tursoErr(results, i) {
  const r = results[i];
  if (!r || r.type !== "ok") return r?.error?.message || "远程库写入失败";
  return null;
}

function cellValue(cell) {
  if (cell && typeof cell === "object") return cell.value ?? "";
  return cell ?? "";
}

function fmtCountDate(yyyymmdd) {
  const s = String(yyyymmdd ?? "");
  if (s === "19000101") return "无日期";
  if (/^\d{8}$/.test(s)) return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
  return s;
}

function fmtTime(ms) {
  const n = Number(ms);
  if (!n) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit",
    }).format(new Date(n));
  } catch {
    return String(ms);
  }
}

function signedQty(m) {
  return m.type === "出库" ? -m.quantity : m.quantity;
}

// 一次 pipeline 查库存、流水；清点单独查（带 model 列，旧表未迁移时退回无 model 列）。
async function fetchData() {
  if (!tursoConfigured()) {
    return { stocks: [], movements: [], counts: [], countsMissing: false, error: "未配置远程库" };
  }
  const results = await tursoPipeline([
    {
      type: "execute",
      stmt: {
        sql: "SELECT material_code, location, tray_code, balance, updated_at FROM ledger_stock ORDER BY material_code, location, tray_code",
        args: [],
      },
    },
    {
      type: "execute",
      stmt: {
        sql: "SELECT move_type, material_code, quantity, location, tray_code, balance_after, created_at FROM ledger_movements ORDER BY created_at DESC LIMIT 1000",
        args: [],
      },
    },
  ]);
  const stockErr = results[0]?.type === "error" ? (results[0].error?.message || "查询失败") : "";
  const stocks = stockErr ? [] : (results[0]?.response?.result?.rows || []).map((r) => ({
    material: cellValue(r[0]),
    location: cellValue(r[1]),
    tray: cellValue(r[2]),
    balance: Number(cellValue(r[3])) || 0,
    updated: cellValue(r[4]),
  }));
  const movements = results[1]?.type === "error" ? [] : (results[1]?.response?.result?.rows || []).map((r) => ({
    type: cellValue(r[0]),
    material: cellValue(r[1]),
    quantity: Number(cellValue(r[2])) || 0,
    location: cellValue(r[3]),
    tray: cellValue(r[4]),
    balanceAfter: Number(cellValue(r[5])) || 0,
    created: cellValue(r[6]),
  }));
  const { rows: countRows, error: countErr } = await queryCounts(true);
  const countsMissing = !!countErr;
  const counts = countsMissing ? [] : countRows.map((r) => ({
    tray: cellValue(r[0]),
    material: cellValue(r[1]),
    date: cellValue(r[2]),
    quantity: Number(cellValue(r[3])) || 0,
    created: cellValue(r[4]),
    model: cellValue(r[5]),
  }));
  return { stocks, movements, counts, countsMissing, error: stockErr };
}

// 清点行查询：先按带 model 列查；旧表还没迁移（无 model 列）时退回无 model 列的查询。
async function queryCounts(withModel) {
  const cols = withModel
    ? "tray_code, material_code, label_date, quantity, created_at, model"
    : "tray_code, material_code, label_date, quantity, created_at";
  const results = await tursoPipeline([{
    type: "execute",
    stmt: {
      sql: "SELECT " + cols + " FROM count_records ORDER BY created_at DESC LIMIT 1000",
      args: [],
    },
  }]);
  const first = results?.[0];
  if (!first || first.type !== "ok") {
    const msg = first?.error?.message || "查询失败";
    if (withModel && /no such column/i.test(msg)) return queryCounts(false);
    return { rows: [], error: msg };
  }
  return { rows: first.response?.result?.rows || [], error: "" };
}

function friendlyError(error) {
  if (error && /no such table/i.test(error)) {
    return "远程库还没有台账表：在 App 台账页点一次同步就会建表，建好后再刷新本页。";
  }
  return error;
}

module.exports = {
  tursoEndpoint,
  tursoConfigured,
  tursoPipeline,
  tursoErr,
  cellValue,
  fmtCountDate,
  fmtTime,
  signedQty,
  fetchData,
  queryCounts,
  friendlyError,
};
