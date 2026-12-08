// 识别逻辑：BoxParser / CandidateNormalizer 规则的 JS 版，逐字移植自 ledger-view。
// 候选结构：{ field: 'material'|'tray'|'date'|'model'|null, value, fill, source, note, recommended }

// 识别候选提取：BoxParser / CandidateNormalizer 规则的 JS 版（与网页版 /count 共用同一份逻辑）。
// 候选结构：{ field: 'material'|'tray'|'date'|'model'|null, value, fill, source, note, recommended }
// value = 显示值；fill = 填进输入框的值（物料已补 01；日期为 yyyy-mm-dd）。

function fixOcrDigits(s) {
  return String(s).replace(/O/g, "0").replace(/o/g, "0")
    .replace(/I/g, "1").replace(/l/g, "1").replace(/\|/g, "1")
    .replace(/S/g, "5").replace(/s/g, "5").replace(/g/g, "9").replace(/B/g, "8");
}

function validDate(y, m, d) {
  if (!y || !m || !d) return null;
  if (y < 2000 || y > 2050 || m < 1 || m > 12 || d < 1) return null;
  const days = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  if (d > days) return null;
  const p = (n) => String(n).padStart(2, "0");
  return String(y) + p(m) + p(d);
}

function toInputDate(yyyymmdd) {
  return yyyymmdd.slice(0, 4) + "-" + yyyymmdd.slice(4, 6) + "-" + yyyymmdd.slice(6, 8);
}

function todayYmd() {
  const t = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return String(t.getFullYear()) + p(t.getMonth() + 1) + p(t.getDate());
}

// 各种写法的日期归一成 yyyymmdd；不合法返回 null。
// 20240907 / 2024-0-07 / 2024.9.7 / 2024/09/07 / 2026年11月1日 / 2026年11月（补 01）。
function normalizeDateRaw(raw) {
  const v = String(raw || "").trim();
  const fixed = fixOcrDigits(v);
  const compact = fixed.replace(/\s+/g, "");
  if (/^\d{8}$/.test(compact)) {
    return validDate(+compact.slice(0, 4), +compact.slice(4, 6), +compact.slice(6, 8));
  }
  let m = compact.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = compact.match(/^(\d{4})年(\d{1,2})月$/);
  if (m) return validDate(+m[1], +m[2], 1);
  m = compact.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = compact.match(/^(\d{4})[-/.](\d{1,2})$/);
  if (m) return validDate(+m[1], +m[2], 1);
  return null;
}

function normalizeMaterial(v) {
  const s = String(v || "").replace(/\s+/g, "");
  if (/^\d{10}$/.test(s)) return s + "01";
  return s;
}

const FIELD_WORDS = new Set([
  "MODEL", "SN", "SAP", "QTY", "DATE", "PANTUM", "PCS", "EA", "NO", "MADE", "IN", "CHINA",
  "SERIAL", "ADDRESS", "WAREHOUSE", "VAT", "EMAIL", "TEL", "FAX", "COMPATIBLE", "WITH", "POWER",
]);

// 从 OCR 全文提取候选：物料、日期、型号、托盘。同一字段可有多个候选，recommended 标出首选。
function extractOcrCandidates(text) {
  const out = [];
  const seen = new Set();
  const push = (c) => {
    const key = c.field + "|" + c.value;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const today = todayYmd();

  // ---- 日期提取（App 同款容错，见 LabelParser.normalizeDateCandidate） ----
  // 数字间可有 OCR 空格（"2026-12-0 5"、"2 026-12-05"），分隔符含全角 －·．；
  // 年份限 2000–2050（validDate 里已限）。先算好每行的日期，供下面两处用：
  // ① 物料提取前把日期片段从行里挖掉，免得料号和日期粘成一串；
  // ② 日期候选本身。
  const D4 = "(\\d(?:\\s*\\d){3})"; // 4 位数字，数字间可有 OCR 空格
  const D12 = "(\\d(?:\\s*\\d)?)"; // 1–2 位数字，数字间可有 OCR 空格
  const SEP = "[-/. _－·．]";
  const DATE_SEP = new RegExp(D4 + "\\s*" + SEP + "\\s*" + D12 + "\\s*" + SEP + "\\s*" + D12 + "(?!\\d)");
  const DATE_CN = new RegExp(D4 + "\\s*年\\s*" + D12 + "\\s*月\\s*" + D12 + "\\s*日(?!\\d)");
  const DATE_YM = new RegExp(D4 + "\\s*年\\s*" + D12 + "\\s*月");
  const DATE_YM_SEP = new RegExp(D4 + "\\s*" + SEP + "\\s*" + D12 + "(?!\\s*\\d)(?!\\s*" + SEP + "\\s*\\d)");
  const dig = (s) => String(s).replace(/\s+/g, "");
  function extractDateFromLine(line) {
    const labeled = /^(DATE|MFG|PD|生产日期|日期)\b/i.test(line) || /(DATE|MFG|生产日期)\s*[:：]/i.test(line);
    const fixedLine = fixOcrDigits(line);
    let ymd = null;
    let span = null;
    let m = fixedLine.match(DATE_SEP) || fixedLine.match(DATE_CN);
    if (m) {
      ymd = validDate(+dig(m[1]), +dig(m[2]), +dig(m[3]));
      if (ymd) span = { start: m.index, len: m[0].length };
    }
    if (!ymd) {
      m = fixedLine.match(DATE_YM) || fixedLine.match(DATE_YM_SEP);
      if (m) {
        ymd = validDate(+dig(m[1]), +dig(m[2]), 1);
        if (ymd) span = { start: m.index, len: m[0].length };
      }
    }
    if (!ymd) {
      // 8 位连写（行内独立的 8 位数字，数字间可有 OCR 空格，如 "2026 08 29"）
      const m8 = fixedLine.match(/(^|\D)(\d(?:\s*\d){7})(?!\d)/);
      if (m8) {
        const d8 = dig(m8[2]);
        ymd = validDate(+d8.slice(0, 4), +d8.slice(4, 6), +d8.slice(6, 8));
        if (ymd) span = { start: m8.index + (m8[1] ? m8[1].length : 0), len: m8[2].length };
      }
    }
    return { ymd, labeled, span };
  }
  const dateByLine = lines.map(extractDateFromLine);
  const blankedLines = lines.map((line, i) => {
    const r = dateByLine[i];
    if (!r.ymd || !r.span) return line;
    return line.slice(0, r.span.start) + " ".repeat(r.span.len) + line.slice(r.span.start + r.span.len);
  });

  // ---- 物料编码 ----
  const materials = []; // { value, std }
  let pendingSapLine = false;
  const considerMaterialToken = (tok, note) => {
    let t = String(tok).replace(/^[.,;:()\[\]"'“”‘’]+|[.,;:()\[\]"'“”‘’]+$/g, "");
    if (!t) return;
    // 69 商品码：13 位 69 开头，不是物料
    if (/^69\d{11}$/.test(t)) {
      push({ field: null, value: t, fill: "", source: "ocr", note: "69 商品码，不是物料编码", recommended: false });
      return;
    }
    if (/^\d{16}(-\d+)?$/.test(t)) return; // 16 位箱号，不进物料
    let digits = null;
    if (/^\d{10,12}$/.test(t)) digits = t;
    else {
      const m = t.match(/(\d{10,12})/);
      if (m) digits = m[1];
      else {
        const fixed = fixOcrDigits(t);
        if (/^\d{10,12}$/.test(fixed)) digits = fixed;
      }
    }
    if (!digits) return;
    if (/^\d{8}$/.test(digits)) return; // 8 位是日期
    const std = digits.length >= 11 && digits.endsWith("01");
    materials.push({ value: digits, std, note: note || "" });
  };
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]; // 原行：订单号 / SAP 判断用
    const scanLine = blankedLines[li]; // 日期已挖掉的行：料号扫描用
    if (line.includes("订单号")) { pendingSapLine = false; continue; }
    if (pendingSapLine) {
      pendingSapLine = false;
      const toks = line.split(/\s+/);
      if (toks.length === 1) { considerMaterialToken(toks[0], "SAP 行下一行"); continue; }
    }
    if (/^SAP[.\s:：]*$/i.test(line)) { pendingSapLine = true; continue; }
    const toks = scanLine.split(/\s+/);
    for (let ti = 0; ti < toks.length; ti++) {
      const t = toks[ti].replace(/^[.,;:()\[\]"'“”‘’]+|[.,;:()\[\]"'“”‘’]+$/g, "");
      if (!t) continue;
      const fixed = fixOcrDigits(t);
      // 连续的短数字碎片拼组：OCR 常把 10 位料号读成 "301 601 2005"，
      // 单个 token 不够 10 位就认不出来。长 token（≥6 位）不参与拼组，
      // 免得把同行两个独立数字（如 8 位订单号 + 料号）粘成错的。
      if (/^\d+$/.test(fixed) && fixed.length <= 5) {
        const frags = [fixed];
        let tj = ti + 1;
        while (tj < toks.length) {
          const nf = fixOcrDigits(toks[tj].replace(/^[.,;:()\[\]"'“”‘’]+|[.,;:()\[\]"'“”‘’]+$/g, ""));
          if (!/^\d+$/.test(nf) || nf.length > 5) break;
          frags.push(nf);
          tj++;
        }
        ti = tj - 1; // 拼过的 token 不再单独处理
        if (frags.length === 1) { considerMaterialToken(t, ""); continue; }
        let joined = frags.join("");
        if (joined.length !== 10 && joined.length !== 12) {
          // 13–14 位且尾部是 ≤3 位的小数字（多半是同行数量）：去掉尾部再试
          if ((joined.length === 13 || joined.length === 14) && frags[frags.length - 1].length <= 3) {
            joined = frags.slice(0, -1).join("");
          }
        }
        if (joined.length === 10 || joined.length === 12) considerMaterialToken(joined, "OCR 数字间空格已合并");
        continue;
      }
      considerMaterialToken(t, "");
    }
  }
  // 同一物料的两种写法（10 位与补 01 后的 12 位）去重，并计出现次数：
  // 同一个值在 OCR 文本里出现多次（多处印刷、条码号与印字重复），越可能是真料号，
  // 误读的数字只出现一次。跟 App 正常 OCR 模式一样：多次匹配才可信，
  // 出现次数多的优先推荐，次数相同再按标准料号（11/12 位末尾 01）优先。
  const matCount = new Map();
  for (const m of materials) {
    const key = normalizeMaterial(m.value);
    matCount.set(key, (matCount.get(key) || 0) + 1);
  }
  const matSeen = new Set();
  const uniqMaterials = materials.filter((m) => {
    const key = normalizeMaterial(m.value);
    if (matSeen.has(key)) return false;
    matSeen.add(key);
    return true;
  }).map((m) => ({ ...m, count: matCount.get(normalizeMaterial(m.value)) || 1 }));
  // 排序：出现次数多的优先；次数相同，标准料号优先；再按首次出现顺序（sort 稳定）。
  uniqMaterials.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.std !== b.std) return a.std ? -1 : 1;
    return 0;
  });
  uniqMaterials.forEach((m, i) => {
    const hitNote = m.count >= 2 ? "多次命中 · " + m.count + " 次" : "";
    const note = [m.note, hitNote].filter(Boolean).join("；");
    push({
      field: "material", value: m.value, fill: normalizeMaterial(m.value),
      source: "ocr", note, recommended: i === 0,
    });
  });

  // ---- 标签日期（结果已在上面 dateByLine 里算好，这里只去重/排序/出候选） ----
  const dates = []; // { ymd, labeled }
  dateByLine.forEach((r) => { if (r.ymd) dates.push({ ymd: r.ymd, labeled: r.labeled }); });
  // 同一日期出现多次（多处印刷、年月日与 8 位连写重复），越可能是真生产日期，误读只出现一次。
  const dateCount = new Map();
  for (const d of dates) dateCount.set(d.ymd, (dateCount.get(d.ymd) || 0) + 1);
  const dateSeen = new Set();
  const uniqDates = dates.filter((d) => {
    if (dateSeen.has(d.ymd)) return false;
    dateSeen.add(d.ymd);
    return true;
  }).map((d) => ({ ...d, count: dateCount.get(d.ymd) || 1 }));
  // 排序：带字段名的优先；次数多的优先；否则优先取“不是今天”的（今天多半来自手机状态栏）
  uniqDates.sort((a, b) => {
    if (a.labeled !== b.labeled) return a.labeled ? -1 : 1;
    if (b.count !== a.count) return b.count - a.count;
    const aToday = a.ymd === today ? 1 : 0;
    const bToday = b.ymd === today ? 1 : 0;
    return aToday - bToday;
  });
  uniqDates.forEach((d, i) => {
    const hitNote = d.count >= 2 ? "多次命中 · " + d.count + " 次" : "";
    const baseNote = d.labeled ? "带 DATE / 生产日期字段" : (d.ymd === today ? "与今天相同，请核对" : "");
    const note = [baseNote, hitNote].filter(Boolean).join("；");
    push({
      field: "date", value: d.ymd, fill: toInputDate(d.ymd),
      source: "ocr", note,
      recommended: i === 0,
    });
  });

  // ---- 型号 ----
  const knownVals = new Set([
    ...uniqMaterials.map((m) => m.value),
    ...uniqMaterials.map((m) => normalizeMaterial(m.value)),
    ...uniqDates.map((d) => d.ymd),
  ]);
  const models = [];
  for (const line of lines) {
    const mm = line.match(/^(MODEL|型号)\s*[:：.\s]\s*([A-Za-z0-9][A-Za-z0-9\-.]*)$/i);
    if (mm && mm[2].length >= 2 && mm[2].length <= 40 && /[A-Za-z]/.test(mm[2]) && /\d/.test(mm[2])) {
      models.push({ value: mm[2], labeled: true });
    }
  }
  for (const line of lines) {
    const toks = line.split(/\s+/);
    for (let ti = 0; ti < toks.length; ti++) {
      const t = toks[ti].replace(/^[.,;:()\[\]"'“”‘’]+|[.,;:()\[\]"'“”‘’]+$/g, "");
      if (!t) continue;
      // "S/N:" 后面那个 token 是序列号，不是型号
      if (/^(S\/N|SN|序列号)[:：]?$/i.test(t)) { ti++; continue; }
      if (t.length < 3 || t.length > 40) continue; // 2 位的 "1A""G7" 多半是英文广告语的误读碎片
      if (!/^[A-Za-z][A-Za-z0-9\-.]*$/.test(t)) continue; // 型号以字母开头（"300W" 是功率，不是型号）
      if (!/[A-Za-z]/.test(t) || !/\d/.test(t)) continue; // 型号须字母数字混排
      if (/^(TP|CA|PA)[A-Za-z0-9]+$/i.test(t)) continue; // 托盘/箱号不是型号
      if (/^(19|20)\d\d[A-Za-z]/.test(t)) continue; // 19xx/20xx 开头带字母：多半是日期误读
      if (/[\u4e00-\u9fff]/.test(t)) continue;
      if (FIELD_WORDS.has(t.toUpperCase())) continue;
      if (knownVals.has(t)) continue;
      if (/^\d+$/.test(t)) continue;
      if (models.some((m) => m.value === t)) continue;
      models.push({ value: t, labeled: false });
      if (models.length >= 5) break;
    }
    if (models.length >= 5) break;
  }
  models.forEach((m, i) => {
    push({
      field: "model", value: m.value, fill: m.value, source: "ocr",
      note: m.labeled ? "带 MODEL / 型号字段" : "可能是型号或序列号，请确认",
      recommended: i === 0 && m.labeled,
    });
  });

  // ---- 托盘号（OCR 文字里的 TP/CA/PA 码） ----
  for (const line of lines) {
    for (const tok of line.split(/\s+/)) {
      const t = tok.replace(/^[.,;:()\[\]"'“”‘’]+|[.,;:()\[\]"'“”‘’]+$/g, "");
      if (/^(TP|CA|PA)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,}$/i.test(t) && t.length <= 40) {
        push({ field: "tray", value: t, fill: t, source: "ocr", note: "", recommended: false });
      }
    }
  }

  return out;
}

// 条码分类（BoxParser 规则）：一个码 → 一个候选（或明确说明无对应字段）。
function classifyBarcode(code) {
  const c = String(code || "").trim().replace(/\s+/g, "");
  if (!c) return null;
  if (/^69\d{11}$/.test(c)) {
    return { field: null, value: c, fill: "", source: "scan", note: "69 商品码，不是物料编码", recommended: false };
  }
  if (/^\d{16}(-\d+)?$/.test(c)) {
    return { field: null, value: c, fill: "", source: "scan", note: "箱号（16 位），不是托盘号", recommended: false };
  }
  if (/^\d{10,12}$/.test(c)) {
    return { field: "material", value: c, fill: normalizeMaterial(c), source: "scan", note: "", recommended: true };
  }
  if (/^\d{8}$/.test(c)) {
    const ymd = validDate(+c.slice(0, 4), +c.slice(4, 6), +c.slice(6, 8));
    if (ymd) return { field: "date", value: ymd, fill: toInputDate(ymd), source: "scan", note: "", recommended: true };
    return { field: null, value: c, fill: "", source: "scan", note: "8 位数字但不是合法日期", recommended: false };
  }
  if (/^(TP|CA|PA)(?=[A-Za-z0-9]*\d)[A-Za-z0-9]+$/i.test(c)) {
    return { field: "tray", value: c, fill: c, source: "scan", note: "", recommended: true };
  }
  if (c.length > 12 && /^\d{12}/.test(c) && /[A-Za-z]/.test(c)) {
    return { field: "material", value: c.slice(0, 12), fill: normalizeMaterial(c.slice(0, 12)), source: "scan", note: "取前 12 位", recommended: true };
  }
  if (/^[A-Za-z0-9][A-Za-z0-9\-.]{3,39}$/.test(c) && /[A-Za-z]/.test(c) && /\d/.test(c)) {
    return { field: "model", value: c, fill: c, source: "scan", note: "可能是型号或序列号，请确认", recommended: false };
  }
  return { field: null, value: c, fill: "", source: "scan", note: "未识别出对应字段", recommended: false };
}
