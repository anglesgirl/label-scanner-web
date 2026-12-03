// 台账查看页：从 /api/ledger 拉数据，客户端渲染三个表；
// 标签页切换与搜索过滤沿用旧版逻辑（show / f）。

var cur = "stock";
function show(which) {
  cur = which;
  document.getElementById("view-stock").style.display = which === "stock" ? "" : "none";
  document.getElementById("view-mv").style.display = which === "mv" ? "" : "none";
  document.getElementById("view-count").style.display = which === "count" ? "" : "none";
  document.getElementById("tab-stock").className = "tab" + (which === "stock" ? " on" : "");
  document.getElementById("tab-mv").className = "tab" + (which === "mv" ? " on" : "");
  document.getElementById("tab-count").className = "tab" + (which === "count" ? " on" : "");
  f();
}
function f() {
  var q = document.getElementById("q").value.trim();
  var box = document.getElementById(cur === "stock" ? "view-stock" : cur === "mv" ? "view-mv" : "view-count");
  box.querySelectorAll("tr").forEach(function (tr) {
    tr.style.display = !q || tr.textContent.indexOf(q) !== -1 ? "" : "none";
  });
}

function escHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
}
function fmtDate8(s) {
  s = String(s || "");
  if (s === "19000101") return "无日期";
  if (/^\d{8}$/.test(s)) return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
  return s;
}
function fmtTimeMs(ms) {
  var n = Number(ms);
  if (!n) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(n));
  } catch (e) { return String(ms); }
}

fetch("/api/ledger").then(function (r) {
  if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
  return r.json();
}).then(function (j) {
  if (!j) return;
  var banner = document.getElementById("banner");
  if (!j.ok) {
    if (banner) { banner.textContent = j.error || "加载失败"; banner.hidden = false; }
    return;
  }
  var stocks = j.stocks || [];
  var movements = j.movements || [];
  var counts = j.counts || [];
  var totalQty = stocks.reduce(function (s, r) { return s + (r.balance || 0); }, 0);
  var countTotal = counts.reduce(function (s, r) { return s + (r.quantity || 0); }, 0);
  document.getElementById("tab-stock").textContent = "库存（" + stocks.length + " 种 · 合计 " + totalQty + " 件）";
  document.getElementById("tab-mv").textContent = "流水（" + movements.length + " 条）";
  document.getElementById("tab-count").textContent = "清点（" + counts.length + " 条 · 合计 " + countTotal + " 件）";
  document.querySelector("#view-stock tbody").innerHTML = stocks.map(function (r) {
    return "<tr><td>" + escHtml(r.material) + "</td><td>" + escHtml(r.location) + "</td><td>" + escHtml(r.tray) + "</td><td class=\"num\">" + escHtml(r.balance) + "</td><td>" + escHtml(fmtTimeMs(r.updated)) + "</td></tr>";
  }).join("");
  document.querySelector("#view-mv tbody").innerHTML = movements.map(function (m) {
    var q = m.type === "出库" ? -m.quantity : m.quantity;
    return "<tr><td>" + escHtml(m.type) + "</td><td>" + escHtml(m.material) + "</td><td class=\"num\">" + (q > 0 ? "+" + q : String(q)) + "</td><td>" + escHtml(m.location) + "</td><td>" + escHtml(m.tray) + "</td><td class=\"num\">" + escHtml(m.balanceAfter) + "</td><td>" + escHtml(fmtTimeMs(m.created)) + "</td></tr>";
  }).join("");
  document.querySelector("#view-count tbody").innerHTML = counts.map(function (r) {
    return "<tr><td>" + escHtml(r.material) + "</td><td>" + escHtml(r.tray) + "</td><td>" + escHtml(r.model || "") + "</td><td>" + escHtml(fmtDate8(r.date)) + "</td><td class=\"num\">" + escHtml(r.quantity) + "</td><td>" + escHtml(fmtTimeMs(r.created)) + "</td></tr>";
  }).join("");
  if (j.countsMissing && banner) {
    banner.textContent = "暂无清点记录：远程库还没有清点表，在 App 清点页点一次同步、或在清点录入记一笔后自动建表。";
    banner.hidden = false;
  }
}).catch(function (e) {
  var banner = document.getElementById("banner");
  if (banner) { banner.textContent = "加载失败：" + (e && e.message); banner.hidden = false; }
});
