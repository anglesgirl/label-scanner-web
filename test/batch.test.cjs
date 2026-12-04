// 批量清单入库测试：BatchHeaderParser 单元测试 + 提交校验 + 本地 harness 静态 200。
// 不碰 Turso、不部署。用法：node test/batch.test.cjs
// 退出码：0 全过，1 有失败。

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) console.log("  ok -", name);
  else { failures++; console.log("  FAIL -", name, "\n    实际:", a, "\n    期望:", e); }
}

// ---- 1. parser：shared.js + batch-parser.js 载入 vm（与浏览器同顺序） ----
const sandbox = { console };
vm.createContext(sandbox);
for (const f of ["public/shared.js", "public/batch-parser.js"]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), sandbox, { filename: f });
}
const extractMaterialCode = sandbox.batchExtractMaterialCode;
const extractProductionDate = sandbox.batchExtractProductionDate;
const isLikelyHeaderCode = sandbox.batchIsLikelyHeaderCode;
const parseBatchHeader = sandbox.parseBatchHeader;

console.log("[parser] extractMaterialCode");
check("带标签 10 位", extractMaterialCode("终端物料编码：1234567890"), "1234567890");
check("带标签 12 位", extractMaterialCode("终端物料编号 123456789012"), "123456789012");
check("带标签 11 位末尾 01", extractMaterialCode("终端物料编码\n20822700301"), "20822700301");
check("带标签 11 位非 01 不认", extractMaterialCode("终端物料编码：20822700302"), null);
check("英文标签 Terminal Material Number", extractMaterialCode("Terminal Material Number: 123456789012"), "123456789012");
check("英文标签 Terminal Material Code", extractMaterialCode("Terminal Material Code 1234567890"), "1234567890");
check("标签在下一行", extractMaterialCode("终端物料编码：\n1234567890"), "1234567890");
check("无标签唯一 12 位候选", extractMaterialCode("数量 5\n123456789012\n备注"), "123456789012");
check("无标签多候选不回收", extractMaterialCode("123456789012\n234567890123"), null);
check("无标签唯一 11 位末尾 01", extractMaterialCode("20822700301"), "20822700301");
check("无标签 10 位不回收（订单号）", extractMaterialCode("订单号 1234567890"), null);
check("无标签 12 位末尾 01 优先", extractMaterialCode("234567890123\n123456789001"), "123456789001");
check("无标签多候选含 01 只剩一个标准", extractMaterialCode("123456789001\n234567890123"), "123456789001");

console.log("[parser] extractProductionDate");
check("生产日期优先", extractProductionDate("生产日期：2026/09/19\n需求日期：2026/09/20"), "20260919");
check("制造日期", extractProductionDate("制造日期 2026-09-19"), "20260919");
check("需求日期次选", extractProductionDate("需求日期：2026/09/20\n2026/09/19"), "20260920");
check("无标签取首次有效日期", extractProductionDate("2026/09/19\n2026/09/20"), "20260919");
check("美国格式 09/19/2026", extractProductionDate("生产日期：09/19/2026"), "20260919");
check("美国格式无标签", extractProductionDate("09/19/2026"), "20260919");
check("日期在标签下一行", extractProductionDate("生产日期\n2026/09/19"), "20260919");
check("日期在标签下两行", extractProductionDate("生产日期\n\n2026/09/19"), "20260919");
check("年月补 01", extractProductionDate("生产日期：2026-09"), "20260901");
check("无效日期跳过取下一个", extractProductionDate("生产日期：2026/13/40\n2026/09/19"), "20260919");
check("英文 Manufacturing Date", extractProductionDate("Manufacturing Date: 2026/09/19"), "20260919");
check("英文 MFG", extractProductionDate("MFG 2026.09.19"), "20260919");

console.log("[parser] parseBatchHeader");
check("表头合并", parseBatchHeader("终端物料编码：1234567890\n生产日期：2026/09/19"), { materialCode: "1234567890", productionDate: "20260919" });
check("表头空", parseBatchHeader(""), { materialCode: "", productionDate: "" });

console.log("[parser] isLikelyHeaderCode");
check("物料 12 位是辅助码", isLikelyHeaderCode("123456789012", "123456789012"), true);
check("69 码是辅助码", isLikelyHeaderCode("6912345678901", ""), true);
check("日期是辅助码", isLikelyHeaderCode("20260919", ""), true);
check("6 位以下数字是辅助码", isLikelyHeaderCode("144", ""), true);
check("物料本身是辅助码", isLikelyHeaderCode("20822700301", "20822700301"), true);
check("P 前缀物料是辅助码", isLikelyHeaderCode("P20822700301", "20822700301"), true);
check("SSCC 20 位是辅助码", isLikelyHeaderCode("00123456789012345678", ""), true);
check("11 开头日期字段是辅助码", isLikelyHeaderCode("1120260919", ""), true);
check("37 开头数量字段是辅助码", isLikelyHeaderCode("37123456", ""), true);
check("8 位 MMDDYYYY 是辅助码", isLikelyHeaderCode("09192026", ""), true);
check("序列号不是辅助码", isLikelyHeaderCode("SCAG2529704B3", ""), false);
check("集成码不是辅助码", isLikelyHeaderCode("SN001,SN002,SN003", ""), false);
check("空码是辅助码", isLikelyHeaderCode("", ""), true);

// ---- 2. 提交校验：lib/validate.js ----
console.log("[validate] normalizeBatchInput");
const { normalizeBatchInput } = require("../lib/validate");
check("10 位补 01 + 码去重", normalizeBatchInput({ tray: "TP1", material: "1234567890", date: "2026-09-19", codes: ["A1", "A2", "A1"] }), { row: { tray: "TP1", material: "123456789001", date: "20260919", codes: ["A1", "A2"] } });
check("日期可选", normalizeBatchInput({ tray: "TP1", material: "123456789012", codes: ["X"] }).row.date, "");
check("托盘必填", normalizeBatchInput({ tray: "", material: "123456789012", codes: ["X"] }).error, "请填写托盘号");
check("物料非法", normalizeBatchInput({ tray: "TP1", material: "123", codes: ["X"] }).error, "物料编码应为 10 位、11 位末尾 01 或 12 位纯数字");
check("集成码含逗号不拆分", normalizeBatchInput({ tray: "TP1", material: "123456789012", codes: ["SN001,SN002"] }).row.codes, ["SN001,SN002"]);
check("空码报错", normalizeBatchInput({ tray: "TP1", material: "123456789012", codes: [] }).error, "集成码不能为空（至少扫/输一个集成码）");
check("非法日期", normalizeBatchInput({ tray: "TP1", material: "123456789012", date: "2026-13-01", codes: ["X"] }).error, "标签日期不是真实日期");
check("11 位末尾 01 通过", normalizeBatchInput({ tray: "TP1", material: "20822700301", codes: ["X"] }).row.material, "20822700301");

// ---- 3. 本地 harness 静态 + API 路由（不碰 Turso：list 未登录应 401） ----
async function smoke() {
  console.log("[server] harness smoke");
  const PORT = 4199;
  const child = spawn(process.execPath, [path.join(ROOT, "test/server.cjs"), String(PORT)], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const up = await new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      if (/label-scanner-web local harness/.test(out)) return resolve(true);
      if (Date.now() - t0 > 10000) return resolve(false);
      setTimeout(tick, 100);
    };
    tick();
  });
  check("harness 启动", up, true);
  if (up) {
    const get = async (p) => {
      const r = await fetch("http://127.0.0.1:" + PORT + p);
      return r.status;
    };
    check("GET / 200", await get("/"), 200);
    check("GET /batch 200", await get("/batch"), 200);
    check("GET /batch.js 200", await get("/batch.js"), 200);
    check("GET /batch-parser.js 200", await get("/batch-parser.js"), 200);
    check("GET /api/batch/list 未登录 401", await get("/api/batch/list"), 401);
  }
  child.kill();
  await new Promise((r) => child.on("exit", r));
}

smoke().then(() => {
  console.log(failures === 0 ? "\n全部通过" : "\n失败 " + failures + " 项");
  process.exit(failures === 0 ? 0 : 1);
}).catch((e) => {
  console.error("测试异常：", e);
  process.exit(1);
});
