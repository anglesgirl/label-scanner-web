// 录入校验（与 App 端 CountStore.saveCount / 单条入库同一口径，
// 由 ledger-view 的 normalizeCountInput / normalizeInboundInput 原样移植，
// 输入由 FormData 改为普通对象 { tray, material, ... }）。

function validDateParts(y, m, d) {
  if (y < 2000 || y > 2050 || m < 1 || m > 12 || d < 1) return false;
  const days = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return d <= (days || 0);
}

function parseDateRaw(dateRaw) {
  // 返回 { date }（yyyymmdd，空记 ""）或 { error }
  if (!dateRaw) return { date: "" };
  const digits = String(dateRaw).replace(/\D/g, "");
  if (!/^\d{8}$/.test(digits)) return { error: "标签日期格式不对，请选日期或填 20260915" };
  const y = Number(digits.slice(0, 4));
  const m = Number(digits.slice(4, 6));
  const d = Number(digits.slice(6, 8));
  if (!validDateParts(y, m, d)) return { error: "标签日期不是真实日期" };
  return { date: digits };
}

function normalizeMaterialCode(material) {
  let m = String(material || "").replace(/\s+/g, "");
  if (m.length === 10 && /^\d{10}$/.test(m)) m += "01";
  return m;
}

function checkMaterial(material) {
  if (!/^\d{12}$/.test(material) && !/^\d{9}01$/.test(material)) {
    return "物料编码应为 10 位、11 位末尾 01 或 12 位纯数字";
  }
  return null;
}

// 清点录入校验：托盘必填；物料 10 位补 01 后须为 12 位或 11 位末尾 01；
// 日期空记 19000101（无日期），有值须为真实日期；数量须为大于 0 的整数。
// 返回 { row } 或 { error }。
function normalizeCountInput(input) {
  const tray = String(input.tray || "").trim();
  const material = normalizeMaterialCode(input.material);
  const model = String(input.model || "").trim().slice(0, 40);
  const dateRaw = String(input.date || "").trim();
  const qty = parseInt(String(input.quantity ?? "").trim(), 10);
  if (!tray) return { error: "请填写托盘号" };
  if (!material) return { error: "请填写物料编码" };
  const matErr = checkMaterial(material);
  if (matErr) return { error: matErr };
  let date = "19000101";
  if (dateRaw) {
    const parsed = parseDateRaw(dateRaw);
    if (parsed.error) return { error: parsed.error };
    date = parsed.date;
  }
  if (!Number.isInteger(qty) || qty <= 0) return { error: "数量必须大于 0" };
  return { row: { tray, material, date, quantity: qty, model } };
}

// 单条入库校验：托盘必填（整批沿用）；物料 10 位补 01；每 SN 一行，
// 数量 = 本次 SN 个数；SN 去重；托盘号保存后不重置（由前端处理）。
// 返回 { row: { tray, material, date, ean69, model, sns } } 或 { error }。
function normalizeInboundInput(input) {
  const tray = String(input.tray || "").trim();
  const material = normalizeMaterialCode(input.material);
  const ean69 = String(input.ean69 || "").replace(/\s+/g, "");
  const model = String(input.model || "").trim().slice(0, 40);
  const dateRaw = String(input.date || "").trim();
  const snRaw = Array.isArray(input.sns)
    ? input.sns.join("\n")
    : String(input.sn_list || input.sns || "");
  const sns = [...new Set(snRaw.split(/[\r\n,，;；\s]+/).map((s) => s.trim()).filter(Boolean))];
  if (!tray) return { error: "请填写托盘号" };
  if (!material) return { error: "请填写物料编码" };
  const matErr = checkMaterial(material);
  if (matErr) return { error: matErr };
  if (ean69 && !/^69\d{11}$/.test(ean69)) return { error: "69 码应为 69 开头的 13 位数字" };
  let date = "";
  if (dateRaw) {
    const parsed = parseDateRaw(dateRaw);
    if (parsed.error) return { error: parsed.error };
    date = parsed.date;
  }
  if (sns.length === 0) return { error: "序列号不能为空（至少扫/输一个序列号）" };
  return { row: { tray, material, date, ean69, model, sns } };
}

// 单箱入库校验（与 App 单箱入库同一口径）：托盘必填；物料 10 位补 01；
// 箱号必填；每 SN 一行，数量 = 本箱 SN 个数；SN 去重；二中心编码可选。
// 返回 { row: { tray, material, secondMaterial, box, date, ean69, model, sns } } 或 { error }。
function normalizeBoxInput(input) {
  const tray = String(input.tray || "").trim();
  const material = normalizeMaterialCode(input.material);
  const secondMaterial = String(input.secondMaterial || "").replace(/\s+/g, "");
  const box = String(input.box || "").trim();
  const ean69 = String(input.ean69 || "").replace(/\s+/g, "");
  const model = String(input.model || "").trim().slice(0, 40);
  const dateRaw = String(input.date || "").trim();
  const snRaw = Array.isArray(input.sns)
    ? input.sns.join("\n")
    : String(input.sn_list || input.sns || "");
  const sns = [...new Set(snRaw.split(/[\r\n,，;；\s]+/).map((s) => s.trim()).filter(Boolean))];
  if (!tray) return { error: "请填写托盘号" };
  if (!material) return { error: "请填写物料编码" };
  const matErr = checkMaterial(material);
  if (matErr) return { error: matErr };
  if (!box) return { error: "请填写箱号" };
  if (ean69 && !/^69\d{11}$/.test(ean69)) return { error: "69 码应为 69 开头的 13 位数字" };
  let date = "";
  if (dateRaw) {
    const parsed = parseDateRaw(dateRaw);
    if (parsed.error) return { error: parsed.error };
    date = parsed.date;
  }
  if (sns.length === 0) return { error: "序列号不能为空（至少扫/输一个序列号）" };
  return { row: { tray, material, secondMaterial, box, date, ean69, model, sns } };
}

// 批量清单入库校验（与 App ListBatchInboundActivity.saveChecked 同一口径，
// 但日期按本项目接口约定为可选）：托盘必填；物料 10 位补 01；
// 每集成码一行（集成码本身可能含逗号分隔多个 SN，整串当一个码，不拆分），
// 数量 = 1；集成码去重；共用同一组物料+生产日期。
// 返回 { row: { tray, material, date, codes } } 或 { error }。
function normalizeBatchInput(input) {
  const tray = String(input.tray || "").trim();
  const material = normalizeMaterialCode(input.material);
  const dateRaw = String(input.date || "").trim();
  const rawCodes = Array.isArray(input.codes) ? input.codes : [input.codes];
  const codes = [...new Set(rawCodes.map((s) => String(s || "").trim()).filter(Boolean))];
  if (!tray) return { error: "请填写托盘号" };
  if (!material) return { error: "请填写物料编码" };
  const matErr = checkMaterial(material);
  if (matErr) return { error: matErr };
  let date = "";
  if (dateRaw) {
    const parsed = parseDateRaw(dateRaw);
    if (parsed.error) return { error: parsed.error };
    date = parsed.date;
  }
  if (codes.length === 0) return { error: "集成码不能为空（至少扫/输一个集成码）" };
  return { row: { tray, material, date, codes } };
}

module.exports = {
  validDateParts,
  parseDateRaw,
  normalizeMaterialCode,
  checkMaterial,
  normalizeCountInput,
  normalizeInboundInput,
  normalizeBoxInput,
  normalizeBatchInput,
};
