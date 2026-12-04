// 批量清单表头解析：BatchHeaderParser 规则的 JS 版，逐字移植自 App 的
// model/BatchHeaderParser.kt。物料只认终端料号，防止把型号/订单号写入。
// isLikelyHeaderCode 预选逻辑也照搬（含 LabelParser.classify 的 JS 版，
// 逐字移植自 App 的 model/LabelParser.kt 的 classify / normalizeDateCandidate）。
// 依赖 shared.js 的 fixOcrDigits / validDate。
// 导出：parseBatchHeader(ocrText) → { materialCode, productionDate }，
//   batchExtractMaterialCode(ocrText)、batchExtractProductionDate(ocrText)、
//   batchIsLikelyHeaderCode(code, materialCode)、batchClassifyLabelValue(value)。

var BATCH_TERMINAL_LABELS = [
  /终端物料(?:编码|编号)/,
  /\bTerminal\s+Material\s+(?:Number|Code)\b/i,
];

/** 仅接受终端料号的 10/12 位数字；型号/Part Number 不会被当成物料编码。 */
function batchExtractMaterialCode(ocrText) {
  var lines = String(ocrText || "").split(/\r?\n/).map(function (l) { return l.trim(); });
  function extractLabeledMaterialNumber(text) {
    var re = /(?<!\d)\d(?:\s*\d){9,11}(?!\d)/g;
    for (var m of String(text || "").matchAll(re)) {
      var digits = m[0].replace(/\D/g, "");
      if (digits.length === 10 || digits.length === 12 ||
        (digits.length === 11 && digits.endsWith("01"))) return digits;
    }
    return null;
  }
  for (var p = 0; p < BATCH_TERMINAL_LABELS.length; p++) {
    var pattern = BATCH_TERMINAL_LABELS[p];
    for (var i = 0; i < lines.length; i++) {
      var match = pattern.exec(lines[i]);
      if (!match) continue;
      var inline = lines[i].slice(match.index + match[0].length);
      var hit = extractLabeledMaterialNumber(inline);
      if (hit) return hit;
      hit = extractLabeledMaterialNumber(lines[i + 1] || "");
      if (hit) return hit;
    }
  }
  // 有些 OCR 帧读到了 12 位值却漏了中文标签。只有当全页恰好一个不同的
  // 12 位候选时才回收；绝不把 10 位订单号提上来。
  // 11 位末尾 01 同样是本厂标准料号，一并回收，末尾 01 的优先。
  var twelve = [];
  var eleven01 = [];
  lines.forEach(function (line) {
    for (var m of line.matchAll(/(?<!\d)\d(?:\s*\d){11}(?!\d)/g)) {
      var d = m[0].replace(/\D/g, "");
      if (twelve.indexOf(d) === -1) twelve.push(d);
    }
    for (var m2 of line.matchAll(/(?<!\d)\d(?:\s*\d){8}01(?!\d)/g)) {
      var d2 = m2[0].replace(/\D/g, "");
      if (eleven01.indexOf(d2) === -1) eleven01.push(d2);
    }
  });
  var stdPool = eleven01.concat(twelve.filter(function (d) { return d.endsWith("01"); }));
  var stdDistinct = [...new Set(stdPool)];
  if (stdDistinct.length === 1) return stdDistinct[0];
  if (twelve.length === 1) return twelve[0];
  return null;
}

var BATCH_DATE_TOKEN = /(?<!\d)(?:\d{4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,2}|\d{1,2}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{4}|\d(?:\s*\d){7}|\d{4}\s*[-/.]\s*\d{1,2}(?!\s*[-/.]\s*\d))(?!\d)/g;

function batchNormalizeDateToken(raw) {
  var value = String(raw || "").replace(/\s+/g, "");
  var y, m, d, mm;
  mm = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  if (mm) { y = +mm[1]; m = +mm[2]; d = +mm[3]; }
  else {
    mm = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(value);
    if (mm) { m = +mm[1]; d = +mm[2]; y = +mm[3]; }
    else {
      mm = /^(\d{4})[-/.](\d{1,2})$/.exec(value);
      if (mm) { y = +mm[1]; m = +mm[2]; d = 1; }
      else if (/^\d{8}$/.test(value)) { y = +value.slice(0, 4); m = +value.slice(4, 6); d = +value.slice(6, 8); }
      else return null;
    }
  }
  return validDate(y, m, d);
}

function batchExtractDate(line) {
  for (var m of String(line || "").matchAll(BATCH_DATE_TOKEN)) {
    var d = batchNormalizeDateToken(m[0]);
    if (d) return d;
  }
  return null;
}

/**
 * 生产/制造日期优先；若单据只有需求日期，则取需求日期；最后按 OCR 中首次出现的有效日期兜底。
 * 覆盖标签常见的 2026/09/19 与美国格式 09/19/2026。
 */
function batchExtractProductionDate(ocrText) {
  var lines = String(ocrText || "").split(/\r?\n/).map(function (l) { return l.trim(); });
  function firstNearLabel(predicate) {
    for (var i = 0; i < lines.length; i++) {
      if (!predicate(lines[i])) continue;
      var end = Math.min(i + 2, lines.length - 1);
      for (var near = i; near <= end; near++) {
        var d = batchExtractDate(lines[near]);
        if (d) return d;
      }
    }
    return null;
  }
  var d = firstNearLabel(function (line) {
    return line.indexOf("生产日期") !== -1 || line.indexOf("制造日期") !== -1 ||
      /manufacturing\s*date|production\s*date|\bmfg\b|\bmfd\b/i.test(line);
  });
  if (d) return d;
  d = firstNearLabel(function (line) {
    return line.indexOf("需求日期") !== -1 || /\bdemand\s*date\b/i.test(line);
  });
  if (d) return d;
  for (var i = 0; i < lines.length; i++) {
    var d2 = batchExtractDate(lines[i]);
    if (d2) return d2;
  }
  return null;
}

// ---- LabelParser.classify 的 JS 版（仅 isLikelyHeaderCode 预选所需） ----
// 返回 [字段, 规范化值] 或 null；字段：date | ean | material10 | material11 | material12 | box | sn。
function batchNormalizeDateCandidate(raw) {
  var value = fixOcrDigits(String(raw || "").trim());
  var digits;
  if (/^\d(?:\s*\d){7}$/.test(value)) {
    digits = value.replace(/\s+/g, "");
  } else {
    // 只有年月（如生产日期 2026-11）：后面补 01 当 1 号。
    var ym = /^(\d{4})\s*[-/. _－·．]\s*(\d{1,2})\s*$/.exec(value);
    if (ym) return validDate(+ym[1].replace(/\s+/g, ""), +ym[2].replace(/\s+/g, ""), 1);
    var sep = /^\s*(\d(?:\s*\d){3})\s*[-/. _－·．]\s*(\d(?:\s*\d){0,1})\s*[-/. _－·．]\s*(\d(?:\s*\d){0,1})\s*$/.exec(value) ||
      /^\s*(\d(?:\s*\d){3})\s*年\s*(\d(?:\s*\d){0,1})\s*月\s*(\d(?:\s*\d){0,1})\s*日\s*$/.exec(value);
    if (sep) {
      return validDate(
        +sep[1].replace(/\s+/g, ""),
        +sep[2].replace(/\s+/g, ""),
        +sep[3].replace(/\s+/g, ""));
    }
    return null;
  }
  if (digits.length !== 8) return null;
  return validDate(+digits.slice(0, 4), +digits.slice(4, 6), +digits.slice(6, 8));
}

function batchClassifyLabelValue(value) {
  var raw = String(value || "").trim();
  var v = raw.replace(/(?<=\d)\s+(?=\d)/g, "");
  if (!v) return null;
  // 日期先基于原始空白结构判定：直接压掉空格会把 `2026 08-29`
  // 粘成 `202608-29`，导致年份/月日边界丢失。
  var date = batchNormalizeDateCandidate(raw);
  if (date) return ["date", date];
  // EAN13 商品码（69 开头）
  if (/^69\d{11}$/.test(v)) return ["ean", v];
  // 物料编码：11 位末尾 01（本厂标准）最优先；
  // 12 位末尾 01 同样是标准料号；10 位（补 01）或 12 位次之。
  if (/^\d{9}01$/.test(v)) return ["material11", v];
  if (/^\d{12}$/.test(v)) return ["material12", v];
  if (/^\d{10}$/.test(v)) return ["material10", v];
  // 箱号：16 位纯数字（-9 后缀已剥掉）。
  var box16 = /^(\d{16})(?:-\d+)?$/.exec(v);
  if (box16) return ["box", box16[1]];
  // 箱号：CA/PA 开头、≥14 位的字母数字混合码。
  if (v.length >= 14 && (/^CA/i.test(v) || /^PA/i.test(v)) && /[A-Za-z]/.test(v)) return ["box", v];
  // SN：字母数字混合
  if (/^[A-Za-z0-9]{6,30}$/.test(v) && /[A-Za-z]/.test(v)) return ["sn", v];
  return null;
}

/** 预选时仅识别明显的标签辅助码；所有码仍留在 UI 中供人工勾选，绝不静默删除。 */
function batchIsLikelyHeaderCode(code, materialCode) {
  var raw = String(code || "").trim();
  if (!raw) return true;
  var classified = batchClassifyLabelValue(raw);
  if (classified) {
    var field = classified[0];
    if (field === "date" || field === "ean" || field === "material10" ||
      field === "material11" || field === "material12") return true;
  }
  if (raw.length <= 6 && /^\d+$/.test(raw)) return true; // 如 QTY 条码 144
  if (raw.length === 8 && /^\d+$/.test(raw)) {
    var monthFirstDate = raw.slice(0, 2) + "/" + raw.slice(2, 4) + "/" + raw.slice(4, 8);
    if (batchNormalizeDateToken(monthFirstDate) != null) return true;
  }
  function compact(value) { return String(value || "").toUpperCase().replace(/[^\p{L}\p{N}]/gu, ""); }
  var normalizedMaterial = compact(materialCode);
  var normalizedCode = compact(raw).replace(/^P/, "");
  if (normalizedMaterial && normalizedCode === normalizedMaterial) return true;
  var digitsAndLetters = compact(raw);
  if (/^(?:00)?\d{18,22}$/.test(digitsAndLetters)) return true; // SCC / SSCC 包装码
  if (/^11\d{8}$/.test(digitsAndLetters)) return true; // GS1 生产日期字段
  if (/^37\d{1,6}$/.test(digitsAndLetters)) return true; // GS1 数量字段
  return false;
}

function parseBatchHeader(ocrText) {
  return {
    materialCode: batchExtractMaterialCode(ocrText) || "",
    productionDate: batchExtractProductionDate(ocrText) || "",
  };
}
