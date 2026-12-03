// 导出 Excel（真实 xlsx，stored 方式打包，无需压缩流）。
// 由 ledger-view 的 buildWorkbook 原样移植；fmt/signedQty 由 lib/turso 提供。

const { fmtCountDate, fmtTime, signedQty } = require("./turso");

function xesc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function strBytes(s) {
  return new TextEncoder().encode(s);
}

function colLetter(i) {
  let s = "";
  i++;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

// rows: 每行是单元格数组，单元格为 { s: 文本 } 或 { n: 数字 }
function sheetXml(headers, rows) {
  const all = [headers.map((h) => ({ s: h })), ...rows];
  const trs = all.map((row, ri) => {
    const tds = row.map((cell, ci) => {
      const ref = colLetter(ci) + (ri + 1);
      if (cell.n !== undefined) return `<c r="${ref}"><v>${cell.n}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t>${xesc(cell.s)}</t></is></c>`;
    }).join("");
    return `<row r="${ri + 1}">${tds}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${trs}</sheetData></worksheet>`;
}

function zipStored(files) {
  // files: [[path, Uint8Array]]，stored（不压缩）打包
  const chunks = [];
  const central = [];
  let offset = 0;
  const push = (b) => chunks.push(b);
  for (const [path, data] of files) {
    const name = strBytes(path);
    const crc = crc32(data);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0, true);
    header.setUint16(8, 0, true);
    header.setUint16(10, 0, true);
    header.setUint16(12, 0, true);
    header.setUint32(14, crc, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, name.length, true);
    header.setUint16(28, 0, true);
    push(new Uint8Array(header.buffer));
    push(name);
    push(data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, 0, true);
    cd.setUint16(14, 0, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint16(30, 0, true);
    cd.setUint16(32, 0, true);
    cd.setUint16(34, 0, true);
    cd.setUint16(36, 0, true);
    cd.setUint32(38, 0, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer));
    central.push(name);
    offset += 30 + name.length + data.length;
  }
  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) {
    chunks.push(c);
    cdSize += c.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(4, 0, true);
  end.setUint16(6, 0, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, cdStart, true);
  end.setUint16(20, 0, true);
  chunks.push(new Uint8Array(end.buffer));
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

// 三个 sheet：库存 / 流水 / 清点（与 ledger-view /export.xlsx 同一格式）。
function buildWorkbook(stocks, movements, counts) {
  const stockRows = stocks.map((r) => [
    { s: r.material }, { s: r.location }, { s: r.tray }, { n: r.balance }, { s: fmtTime(r.updated) },
  ]);
  const mvRows = movements.map((m) => [
    { s: m.type }, { s: m.material }, { n: signedQty(m) }, { s: m.location },
    { s: m.tray }, { n: m.balanceAfter }, { s: fmtTime(m.created) },
  ]);
  const countRows = (counts || []).map((r) => [
    { s: r.material }, { s: r.tray }, { s: r.model || "" }, { s: fmtCountDate(r.date) }, { n: r.quantity }, { s: fmtTime(r.created) },
  ]);
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="库存" sheetId="1" r:id="rId1"/><sheet name="流水" sheetId="2" r:id="rId2"/><sheet name="清点" sheetId="3" r:id="rId3"/></sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>` +
    `</Relationships>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills><fill><patternFill patternType="none"/></fill></fills>` +
    `<borders><border/></borders><cellStyleXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
    `</styleSheet>`;
  return zipStored([
    ["[Content_Types].xml", strBytes(contentTypes)],
    ["_rels/.rels", strBytes(rels)],
    ["xl/workbook.xml", strBytes(workbook)],
    ["xl/_rels/workbook.xml.rels", strBytes(wbRels)],
    ["xl/styles.xml", strBytes(styles)],
    ["xl/worksheets/sheet1.xml", strBytes(sheetXml(["物料编码", "库位", "托盘号", "结存", "更新时间"], stockRows))],
    ["xl/worksheets/sheet2.xml", strBytes(sheetXml(["类型", "物料编码", "数量", "库位", "托盘号", "登记后结存", "时间"], mvRows))],
    ["xl/worksheets/sheet3.xml", strBytes(sheetXml(["物料编码", "托盘号", "型号", "标签日期", "数量", "时间"], countRows))],
  ]);
}

module.exports = { buildWorkbook, sheetXml, zipStored };
