// OCR 候选提取测试：shared.js 的 extractOcrCandidates。
// 背景（2026-12-08 截图那张标签）：OCR 常把数字串读成带空格的碎片
// （"301 601 2005"、"2026-12-0 5"），旧版 DATE_SEP 不允许数字间空格、
// 物料按空白切 token，导致物料和日期都认不出来；型号规则太松，
// 英文广告语的误读碎片（"1A""G7""300W"）全进了候选。
// 用法：node test/ocr.test.cjs（不碰 Turso、不部署）。退出码：0 全过，1 有失败。

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, "public/shared.js"), "utf8"), sandbox, { filename: "public/shared.js" });
const extract = sandbox.extractOcrCandidates;

let failures = 0;
function fields(text) {
  const out = {};
  for (const c of extract(text)) {
    if (!c.field) continue;
    if (!out[c.field]) out[c.field] = [];
    out[c.field].push(c.fill || c.value);
  }
  return out;
}
function check(name, text, expected) {
  const a = JSON.stringify(fields(text));
  const e = JSON.stringify(expected);
  if (a === e) console.log("  ok -", name);
  else { failures++; console.log("  FAIL -", name, "\n    实际:", a, "\n    期望:", e); }
}
function checkAbsent(name, text, field, value) {
  const got = (fields(text)[field] || []).includes(value);
  if (!got) console.log("  ok -", name);
  else { failures++; console.log("  FAIL -", name, "：不应出现", field, value); }
}

const LABEL = [
  "IT-300",
  "PH-300",
  "301 601 2005 2026-12-05",
  "S/N: WA1EV00H3T",
  "Sharp Text, Vibrant Colors",
  "Save more over time",
  "Simple and Intuitive Operation",
  "Compact Size, Powerful Performance",
].join("\n");

// 截图那张标签：物料 + 日期 + 型号都要认出来，序列号不进型号
check("截图标签", LABEL, {
  material: ["301601200501"],
  date: ["2026-12-05"],
  model: ["IT-300", "PH-300"],
});
// 日期数字内插空格：不能错认成 2026-01-01
check("日期 2026-12-0 5", "2026-12-0 5", { date: ["2026-12-05"] });
check("日期 2 026-12-05", "2 026-12-05", { date: ["2026-12-05"] });
// 干净同行：料号和日期不能粘成一串
check("干净同行", "3016012005 2026-12-05", { material: ["301601200501"], date: ["2026-12-05"] });
// 全角分隔符
check("全角 2026－12－05", "2026－12－05", { date: ["2026-12-05"] });
// 年月 + 料号同行：不能把料号前两位当成"日"
check("2026-12 + 料号", "2026-12 3016012005", { material: ["301601200501"] });
checkAbsent("2026-12 + 料号无错日期", "2026-12 3016012005", "date", "2026-12-30");
// 碎片拼组
check("30160 12005", "30160 12005", { material: ["301601200501"] });
check("料号 + 数量同行", "301 601 2005 144", { material: ["301601200501"] });
// 16 位箱号碎片不能拼成错的料号
checkAbsent("箱号碎片不成料", "1110 0540 2500 0029", "material", "111005402500");
// 8 位连写带空格
check("2026 08 29", "2026 08 29", { date: ["2026-08-29"] });
// 中文日期带空格
check("2026年1 2月0 5日", "2026年1 2月0 5日", { date: ["2026-12-05"] });
// 型号垃圾碎片进不了候选
checkAbsent("1A 不进型号", "1A G7 1B 300W", "model", "1A");
checkAbsent("G7 不进型号", "1A G7 1B 300W", "model", "G7");
checkAbsent("300W 不进型号", "1A G7 1B 300W", "model", "300W");
// 既有行为不变
check("8 位连写", "20240907", { date: ["2024-09-07"] });
check("16 位箱号", "1110054025000029", {});
check("型号字段", "型号：CPT-230", { model: ["CPT-230"] });
check("S/N 行不进型号", "S/N: WA1EV00H3T", {});

if (failures) { console.log("\n失败 " + failures + " 项"); process.exit(1); }
console.log("\n全部通过");
