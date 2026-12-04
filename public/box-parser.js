// 单箱标签解析：BoxParser 规则的 JS 版，逐字移植自 App 的
// model/BoxParser.kt（2026-08-11 真实标签 DL-5120P 校准）。
// 输入：barcodes（条码值数组）+ ocrText（OCR 全文）。
// 返回：{ materialCode, secondMaterialCode, boxCode, productionDate, model,
//   ean69, materialFromEan69, serialNumbers, ocrFallbackSns, allBarcodes,
//   boxFromSn, hasData }。
// 依赖 shared.js 的 fixOcrDigits / validDate / normalizeMaterial / todayYmd。
// 69 码反查物料是异步（走 /api/inbound/lookup69），不在这里做，由调用方补。

function parseBoxLabel(barcodes, ocrText) {
  barcodes = (barcodes || []).map(function (c) { return String(c || "").trim(); }).filter(Boolean);
  var ocrTextLines = String(ocrText || "").split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
  var isTimeLine = function (l) { return /^\d{1,2}:\d{2}$/.test(l); };
  var isWeekLine = function (l) { return /^星期[一二三四五六日天]$/.test(l); };
  var isDateLikeLine = function (l) {
    return /^\d{8}$/.test(l) || /^\d{4}[-/. ]\d{1,2}[-/. ]\d{1,2}$/.test(l) ||
      /^\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日$/.test(l);
  };
  var hasWeekLine = ocrTextLines.some(isWeekLine);
  // 相机水印剔除：状态栏时间/星期/紧邻的日期行丢弃（翻拍/截屏时 OCR 会读进状态栏）。
  var ocrLines = ocrTextLines.filter(function (l, i) {
    if (isTimeLine(l) || isWeekLine(l)) return false;
    if (isDateLikeLine(l)) {
      var prevIsTime = i > 0 && isTimeLine(ocrTextLines[i - 1]);
      var nextIsWeek = i + 1 < ocrTextLines.length && isWeekLine(ocrTextLines[i + 1]);
      var dottedAndWeek = /^\d{4}\.\d{2}\.\d{2}$/.test(l) && hasWeekLine;
      return !prevIsTime && !nextIsWeek && !dottedAndWeek;
    }
    return true;
  });

  function preferMaterial(current, candidate) {
    if (!current) return candidate;
    var candIsStd = candidate.length >= 11 && candidate.length <= 12 &&
      /^\d+$/.test(candidate) && candidate.slice(-2) === "01";
    return (current.length === 10 && candIsStd) ? candidate : current;
  }
  function isPadPair(a, b) {
    return (a.length === 10 && b === a + "01") || (b.length === 10 && a === b + "01");
  }
  // 各种写法的日期归一成 yyyymmdd；不合法返回 null（与 BoxParser.normalizeDate 同款容错）。
  function normalizeBoxDate(raw) {
    var value = String(raw || "").trim().replace(/^[.,;:()\[\]"'“”‘’]+|[.,;:()\[\]"'“”‘’]+$/g, "");
    value = fixOcrDigits(value);
    var compact = value.replace(/\s+/g, "");
    if (/^\d{8}$/.test(compact)) {
      return validDate(+compact.slice(0, 4), +compact.slice(4, 6), +compact.slice(6, 8));
    }
    var m = compact.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日$/);
    if (m) return validDate(+m[1], +m[2], +m[3]);
    m = compact.match(/^(\d{4})年(\d{1,2})月$/);
    if (m) return validDate(+m[1], +m[2], 1);
    m = compact.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) return validDate(+m[1], +m[2], +m[3]);
    m = compact.match(/^(\d{4})[-/.](\d{1,2})$/);
    if (m) return validDate(+m[1], +m[2], 1);
    return null;
  }
  // 行内任意位置的日期（如 "DATE: 2024-0-7" 字段行），数字间允许 OCR 空白。
  function findDateInLine(line) {
    var fixed = fixOcrDigits(String(line || ""));
    var m = fixed.match(/(\d{4})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})/) ||
      fixed.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (m) {
      var d = validDate(+m[1].replace(/\s+/g, ""), +m[2].replace(/\s+/g, ""), +m[3].replace(/\s+/g, ""));
      if (d) return d;
    }
    m = fixed.match(/(\d{4})\s*[-/.]\s*(\d{1,2})(?!\s*[-/.]\s*\d)/) ||
      fixed.match(/(\d{4})\s*年\s*(\d{1,2})\s*月/);
    if (m) {
      var d2 = validDate(+m[1].replace(/\s+/g, ""), +m[2].replace(/\s+/g, ""), 1);
      if (d2) return d2;
    }
    return null;
  }

  var material = "", ean = "", materialFromEan69 = false;
  var barcodeMaterial = "", sapLineMaterial = "", bareOcrMaterial = "";
  var box = "", date = "", model = "";
  var sns = [];
  var ocrFallback = {};
  var classified = [];

  var EAN13 = /^69\d{11}$/;
  var SAP_NUM = /^\d{10,12}$/;
  var BOX16 = /^(\d{16})(?:-\d+)?$/;
  var DATE_SEP = /^\d{4}[-/. ]\d{1,2}[-/. ]\d{1,2}$/;
  var DATE8 = /^\d{8}$/;

  // 第 1 轮条码：EAN13 / 16 位箱号 / 纯数字 SAP 物料号。
  barcodes.forEach(function (c) {
    classified.push(c);
    var box16 = (BOX16.exec(c) || [])[1];
    if (EAN13.test(c) && !ean) ean = c;
    else if (box16 && !box) box = box16;
    else if (SAP_NUM.test(c)) {
      material = preferMaterial(material, c);
      barcodeMaterial = preferMaterial(barcodeMaterial, c);
    }
  });

  // 第 2 步：条码前缀提取物料（混合码前 12 位是纯数字时即 SAP 物料）。
  if (!material) {
    for (var i = 0; i < barcodes.length; i++) {
      var c2 = barcodes[i];
      if (c2.length > 12 && /^\d{12}/.test(c2) && /[A-Za-z]/.test(c2)) { material = c2.slice(0, 12); break; }
    }
  }
  // 条码没有物料时，OCR 才作为补充来源（订单号行整行跳过）。
  var pendingSapLine = false;
  ocrLines.forEach(function (line) {
    var l = line.trim();
    if (!l) return;
    if (l.indexOf("订单号") !== -1) { pendingSapLine = false; return; }
    var upper = l.toUpperCase();
    if (pendingSapLine) {
      pendingSapLine = false;
      if (SAP_NUM.test(l)) {
        material = preferMaterial(material, l);
        sapLineMaterial = preferMaterial(sapLineMaterial, l);
        return;
      }
    }
    if (SAP_NUM.test(l)) {
      material = preferMaterial(material, l);
      bareOcrMaterial = preferMaterial(bareOcrMaterial, l);
    } else if (/^SAP/i.test(upper)) {
      var found = (l.match(/(\d{10,12})/) || [])[1];
      if (found) {
        material = preferMaterial(material, found);
        sapLineMaterial = preferMaterial(sapLineMaterial, found);
      } else {
        pendingSapLine = true;
      }
    } else {
      // 一行并排两个字段时按空白拆段，逐段找 10~12 位 SAP 号。
      var parts = l.split(/\s+/).map(function (p) { return p.trim(); }).filter(Boolean);
      for (var j = 0; j < parts.length; j++) {
        if (SAP_NUM.test(parts[j])) {
          material = preferMaterial(material, parts[j]);
          bareOcrMaterial = preferMaterial(bareOcrMaterial, parts[j]);
          break;
        }
      }
    }
  });

  // ---- 生产日期：字段行优先；否则裸日期里优先取“不是今天”的 ----
  var today = todayYmd();
  var bareDates = [];
  ocrLines.forEach(function (line) {
    var l = line.trim();
    if (!l) return;
    var upper = l.toUpperCase();
    if (!date && (/^DATE/.test(upper) || /^MFG/.test(upper) || upper.indexOf("生产日期") === 0 || /^PD/.test(upper))) {
      var d0 = findDateInLine(l);
      if (d0) date = d0;
    }
    var nd = normalizeBoxDate(l) || findDateInLine(l);
    if (nd) bareDates.push(nd);
  });
  if (!date) {
    date = bareDates.filter(function (d) { return d !== today; })[0] || bareDates[0] || "";
  }

  // ---- 型号：全局候选 + 排除已知 ----
  if (!model) {
    var labelWords = {
      "MODEL": 1, "SN": 1, "SAP": 1, "SAP.": 1, "QTY": 1, "QTY.": 1, "DATE": 1, "DATE.": 1,
      "PANTUM": 1, "序列号": 1, "物料编码": 1, "物料": 1, "型号": 1, "数量": 1, "日期": 1,
      "中国制造": 1, "MADE IN CHINA": 1,
    };
    var known = {};
    [material, box, ean].forEach(function (v) { if (v) known[v] = 1; });
    barcodes.forEach(function (b) { if (b) known[b] = 1; });
    sns.forEach(function (s) { known[s] = 1; });
    var modelPrefix = [];
    var candidates = ocrLines.map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
      // "Model:XXX"（App 原样）或 "MODEL XXX"（空格分隔）都认；分隔符必须有，
      // 否则 "MODEL123" 这种整词会被误拆成 "123"。
      var m = /^Model\s*[:：]\s*([A-Za-z0-9][A-Za-z0-9\-]*)$/i.exec(l) ||
        /^Model\s+([A-Za-z0-9][A-Za-z0-9\-]*)$/i.exec(l);
      if (m) { modelPrefix.push(m[1]); return m[1]; }
      return l;
    }).filter(function (l) {
      var up = l.toUpperCase();
      if (labelWords[up]) return false;
      if (/[\u4e00-\u9fff]/.test(l)) return false;
      if (l.length < 2 || l.length > 40) return false;
      if (!/^[A-Za-z0-9\-.]+$/.test(l)) return false;
      if (!/[A-Za-z]/.test(l)) return false;
      if (known[l]) return false;
      if (/^\d+\s*(PCS|PC|EA|个)?$/i.test(l)) return false;
      if (DATE_SEP.test(l) || DATE8.test(l)) return false;
      return true;
    });
    model = modelPrefix[0] ||
      candidates.filter(function (c) { return c.indexOf("-") !== -1; })[0] ||
      candidates[0] || "";
  }

  // 第 3 轮条码：混合码区分 SN / 箱号（按格式特征：CA/PA 开头且 ≥14 位 → 箱号）。
  var allMixedCodes = barcodes.filter(function (c) {
    return c && /[A-Za-z]/.test(c) && !EAN13.test(c) && !SAP_NUM.test(c);
  });
  barcodes.forEach(function (code) {
    var c = code.trim();
    if (!c || c === material || c === ean) return;
    if (c.indexOf(",") !== -1 || c.indexOf(";") !== -1) {
      // 多值码（QR 集成 SN）：拆分成多个 SN 全部加入，69 码绝不进序列号。
      c.split(/[,;，；\s]+/).filter(function (p) { return p.length >= 6; })
        .filter(function (p) { return !EAN13.test(p); })
        .forEach(function (sn) {
          if (sn !== material && sn !== ean && sns.indexOf(sn) === -1) sns.push(sn);
        });
      return;
    }
    if (!/[A-Za-z]/.test(c)) return; // 纯数字非 SAP（PO/SO）忽略
    var looksLikeBoxCode = c.length >= 14 && (/^CA/i.test(c) || /^PA/i.test(c));
    if (looksLikeBoxCode && !box) {
      box = c;
      if (allMixedCodes.length === 1 && sns.indexOf(c) === -1) sns.push(c);
    } else if (looksLikeBoxCode && box === c) {
      // 同值重复，忽略
    } else if (c !== material && c !== box && sns.indexOf(c) === -1) {
      sns.push(c);
    }
  });

  // 序列号 OCR 兜底：只有条码通道没给出 SN 时，才从 OCR 行里找。
  // 硬门槛：全字母数字、含字母且含数字、不是字段名（纯英文单词从来不是 SN）。
  if (sns.length === 0) {
    var fieldWords = {
      "MODEL": 1, "SERIAL": 1, "SN": 1, "SAP": 1, "SAP.": 1, "QTY": 1, "QTY.": 1,
      "DATE": 1, "DATE.": 1, "PANTUM": 1, "PCS": 1, "EA": 1, "NO": 1, "NO.": 1,
      "MADE": 1, "IN": 1, "CHINA": 1, "ADDRESS": 1, "WAREHOUSE": 1, "VAT": 1,
      "EMAIL": 1, "TEL": 1, "FAX": 1, "COMPATIBLE": 1, "WITH": 1, "POWER": 1,
      "MODEL.": 1, "PANTUM.": 1,
    };
    var known2 = {};
    [material, box, ean, model].forEach(function (v) { if (v) known2[v] = 1; });
    sns.forEach(function (s) { known2[s] = 1; });
    ocrLines.forEach(function (line) {
      var l = line.trim();
      while (l && !/[A-Za-z0-9]/.test(l[0])) l = l.slice(1).trim();
      if (l.length < 6 || l.length > 40) return;
      if (!/^[A-Za-z0-9]+$/.test(l)) return;
      if (!/[A-Za-z]/.test(l)) return;
      if (!/\d/.test(l)) return;
      if (fieldWords[l.toUpperCase()]) return;
      if (known2[l]) return;
      if (EAN13.test(l)) return;
      sns.push(l);
      ocrFallback[l] = true;
    });
  }

  // 单台机器标签：箱号就是序列号（SN 恰好 1 个、无独立箱号、非集成码拆分）。
  var hasIntegratedCode = barcodes.some(function (b) {
    return b.indexOf(",") !== -1 || b.indexOf(";") !== -1 || b.indexOf("，") !== -1 || b.indexOf("；") !== -1;
  });
  var boxFromSn = false;
  if (!box && sns.length === 1 && !hasIntegratedCode) {
    box = sns[0];
    boxFromSn = true;
  }

  // 双物料编码：条码 SAP + OCR “SAP.” 行印制 SAP 同时出现且不同值。
  var secondMaterial = "";
  var dualByBarcode = barcodeMaterial && sapLineMaterial &&
    barcodeMaterial !== sapLineMaterial && !isPadPair(barcodeMaterial, sapLineMaterial);
  var dualByOcr = !dualByBarcode && !barcodeMaterial &&
    bareOcrMaterial.length >= 11 && bareOcrMaterial.length <= 12 && sapLineMaterial &&
    bareOcrMaterial !== sapLineMaterial && !isPadPair(bareOcrMaterial, sapLineMaterial);
  if (dualByBarcode) {
    material = barcodeMaterial;
    secondMaterial = sapLineMaterial;
    materialFromEan69 = false;
  } else if (dualByOcr) {
    material = bareOcrMaterial;
    secondMaterial = sapLineMaterial;
    materialFromEan69 = false;
  }

  // 物料编码统一补位：10 位 SAP 号 → 补 01 成 12 位；第二编码保持印制原值。
  if (material.length === 10) material += "01";

  return {
    materialCode: material,
    secondMaterialCode: secondMaterial,
    boxCode: box,
    productionDate: date,
    model: model,
    ean69: ean,
    materialFromEan69: materialFromEan69,
    serialNumbers: sns,
    ocrFallbackSns: Object.keys(ocrFallback),
    allBarcodes: classified,
    boxFromSn: boxFromSn,
    hasData: classified.length > 0 || !!material || !!secondMaterial || !!box ||
      sns.length > 0 || !!date,
  };
}
