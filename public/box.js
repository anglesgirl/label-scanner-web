(function () {
  function $(id) { return document.getElementById(id); }
  var ZXING_URLS = [
    "https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js",
    "https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js",
  ];
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error("加载失败：" + src)); };
      document.head.appendChild(s);
    });
  }
  function loadWithFallback(urls) {
    var p = Promise.reject(new Error("no url"));
    urls.forEach(function (u) { p = p.catch(function () { return loadScript(u); }); });
    return p;
  }
  // Tesseract 走自家镜像 + 同源本地 worker/core（与 /inbound 同一路子）。
  var TESS_MIRROR = "https://gh.anglesya.win/anglesgirl/tessdata/raw/main/";
  var TESS_URLS = [
    "/tesseract/tesseract.min.js",
    TESS_MIRROR + "tesseract.min.js",
    "https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js",
  ];
  var TESS_WORKER = "/tesseract/worker.min.js";
  var TESS_CORE = "/tesseract/core";
  var TESS_LANG = TESS_MIRROR + "4.0.0/";
  var sharedOcrWorker = null;
  var sharedOcrWorkerPromise = null;
  function getSharedOcrWorker(onProgress) {
    if (sharedOcrWorker) return Promise.resolve(sharedOcrWorker);
    if (sharedOcrWorkerPromise) return sharedOcrWorkerPromise;
    var opts = {
      workerPath: TESS_WORKER,
      corePath: TESS_CORE,
      langPath: TESS_LANG,
    };
    if (onProgress) opts.logger = onProgress;
    sharedOcrWorkerPromise = loadWithFallback(TESS_URLS).then(function () {
      return Tesseract.createWorker("eng+chi_sim", 1, opts);
    }).then(function (worker) {
      sharedOcrWorker = worker;
      return worker;
    }).catch(function (e) {
      sharedOcrWorkerPromise = null;
      throw e;
    });
    return sharedOcrWorkerPromise;
  }
  function terminateSharedOcrWorker() {
    if (sharedOcrWorkerPromise) {
      sharedOcrWorkerPromise.then(function (w) { try { w.terminate(); } catch (e) {} }).catch(function () {});
    }
    sharedOcrWorker = null;
    sharedOcrWorkerPromise = null;
  }
  var scanDlGen = 0;
  var scanDlMax = 0;
  function showScanDownload() {
    var d = $("scan-download");
    if (d) d.hidden = false;
    var v = $("scan-video");
    if (v) v.hidden = true;
    var b = $("scan-dl-btns");
    if (b) b.hidden = true;
    scanDlMax = 0;
    setScanDlProgress(3, "正在加载识别库…");
  }
  function hideScanDownload() {
    var d = $("scan-download");
    if (d) d.hidden = true;
    var v = $("scan-video");
    if (v) v.hidden = false;
  }
  function setScanDlProgress(pct, note) {
    pct = Math.max(0, Math.min(100, pct));
    if (pct < scanDlMax) pct = scanDlMax;
    scanDlMax = pct;
    var f = $("scan-dl-fill");
    if (f) f.style.width = pct + "%";
    if (note != null) {
      var n = $("scan-dl-note");
      if (n) n.textContent = note;
    }
    var t = document.querySelector("#scan-download .dl-title");
    if (t) t.textContent = pct >= 100 ? "下载完成" : "正在下载识别组件… " + Math.round(pct) + "%";
  }
  function scanDlLogger(m) {
    var pct = null, note = null;
    if (m.status === "loading tesseract core") {
      pct = 5 + (m.progress || 0) * 10; note = "正在加载识别核心…";
    } else if (m.status === "initializing tesseract") {
      pct = 18; note = "正在初始化识别…";
    } else if (m.status === "loading language traineddata") {
      pct = 25 + (m.progress || 0) * 65; note = "正在下载语言数据（首次约 30MB，之后浏览器缓存）…";
    } else if (m.status === "initializing api") {
      pct = 95; note = "正在初始化识别…";
    }
    if (pct != null) setScanDlProgress(pct, note);
  }
  function setStatus(t) { $("box-status").textContent = t || ""; }
  function setScanStatus(t) { $("scan-status").textContent = t || ""; }

  // ---- 托盘号：整批沿用（localStorage），保存后不清空；未填前禁用扫码/保存 ----
  // 与 /inbound 同一键名，两个页面共用同一托盘号。
  var TRAY_KEY = "inbound_tray";
  var trayInput = $("f-tray");
  if (!trayInput.value) {
    try { trayInput.value = localStorage.getItem(TRAY_KEY) || ""; } catch (e) {}
  }
  function updateTrayGate() {
    var hasTray = trayInput.value.trim() !== "";
    // 托盘号自己的扫码按钮不参与禁用，否则没填托盘就永远扫不了托盘号
    document.querySelectorAll("[data-scan-target]:not([data-scan-target='tray']), #btn-add-sn, #btn-save, #btn-lookup69").forEach(function (b) {
      b.disabled = !hasTray;
    });
    if (!hasTray) setStatus("⚠️ 请先填写托盘号（必填），才能扫描入库");
    else if (!$("box-status").textContent || $("box-status").textContent.indexOf("请先填写托盘号") === 0) setStatus("");
  }
  function refreshTrayStats() {
    var tray = trayInput.value.trim();
    var el = $("tray-stats");
    if (!tray) { el.textContent = "当前托盘已保存：—"; return; }
    fetch("/api/box/traycount?tray=" + encodeURIComponent(tray)).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) { el.textContent = "当前托盘已保存：查询失败（" + j.error + "）"; return; }
      el.textContent = "当前托盘已保存：已存箱数 " + (j.box_count || 0) + " 条 · 已存 SN 数 " + (j.sn_count || 0) + " 个";
    }).catch(function () { el.textContent = "当前托盘已保存：查询失败"; });
  }
  var trayTimer = null;
  trayInput.addEventListener("input", function () {
    try { localStorage.setItem(TRAY_KEY, trayInput.value.trim()); } catch (e) {}
    updateTrayGate();
    if (trayTimer) clearTimeout(trayTimer);
    trayTimer = setTimeout(refreshTrayStats, 500);
  });
  updateTrayGate();
  refreshTrayStats();

  // ---- 序列号列表：去重、删行、点改；OCR 兜底的标“⚠️OCR推定”提醒核对 ----
  var snList = [];
  var snFromOcr = {};
  function renderSnList() {
    var box = $("sn-list");
    box.innerHTML = "";
    snList.forEach(function (sn, i) {
      var row = document.createElement("div");
      row.className = "sn-row";
      var v = document.createElement("span");
      v.className = "v";
      v.textContent = (i + 1) + ". " + sn;
      if (snFromOcr[sn]) {
        var tag = document.createElement("span");
        tag.className = "ocr-tag";
        tag.textContent = "  ⚠️OCR推定";
        v.appendChild(tag);
      }
      v.addEventListener("click", function () {
        var nv = prompt("修正序列号", sn);
        if (nv == null) return;
        nv = String(nv).trim();
        if (!nv || nv === sn) return;
        if (snList.indexOf(nv) !== -1) { setStatus("序列号 " + nv + " 已在列表里（去重）。"); return; }
        delete snFromOcr[sn];
        snList[i] = nv;
        renderSnList();
        setStatus("已修正序列号。");
      });
      var del = document.createElement("button");
      del.type = "button";
      del.textContent = "删除";
      del.addEventListener("click", function () { delete snFromOcr[snList[i]]; snList.splice(i, 1); renderSnList(); updateStatus(); });
      row.appendChild(v);
      row.appendChild(del);
      box.appendChild(row);
    });
    updateStatus();
    $("btn-save").textContent = snList.length <= 1
      ? "✅ 保存整箱（每 SN 一行）"
      : "✅ 保存整箱（" + snList.length + " 条，共享字段）";
  }
  function updateStatus() {
    var n = snList.length;
    if (n === 0) setStatus("序列号 0 个");
    else setStatus("📦 序列号 " + n + " 个，保存后每 SN 一行");
  }
  function addSn(raw) {
    var sn = String(raw || "").trim();
    if (!sn) return;
    if (snList.indexOf(sn) !== -1) { setStatus("序列号 " + sn + " 已在列表里（去重）。"); return; }
    snList.push(sn);
    renderSnList();
    setStatus("已加序列号 " + sn + "（共 " + snList.length + " 个）。");
  }
  function replaceSnList(list, ocrFallback) {
    snList = [];
    snFromOcr = {};
    (list || []).forEach(function (sn) {
      sn = String(sn || "").trim();
      if (!sn || snList.indexOf(sn) !== -1) return;
      snList.push(sn);
    });
    (ocrFallback || []).forEach(function (sn) { snFromOcr[sn] = true; });
    renderSnList();
  }
  $("btn-add-sn").addEventListener("click", function () {
    addSn($("f-sn").value);
    $("f-sn").value = "";
    $("f-sn").focus();
  });
  $("f-sn").addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); addSn($("f-sn").value); $("f-sn").value = ""; }
  });

  // ---- 保存整箱：每 SN 一行，数量 = 本箱 SN 个数；保存后清空本箱，托盘保留 ----
  $("box-form").addEventListener("submit", function (e) {
    e.preventDefault();
    if (snList.length === 0) { setStatus("序列号不能为空（至少扫/输一个序列号）。"); return; }
    var payload = {
      tray: trayInput.value.trim(),
      material: $("f-material").value,
      secondMaterial: $("f-second-material").value,
      box: $("f-box").value,
      ean69: $("f-ean69").value,
      model: $("f-model").value,
      date: $("f-date").value,
      sns: snList.slice(),
    };
    setStatus("正在保存…");
    fetch("/api/box/submit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
      .then(function (r) {
        if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
        return r.json();
      })
      .then(function (j) {
        if (!j) return;
        if (!j.ok) { setStatus("保存失败：" + (j.error || "未知错误")); return; }
        showBanner("✅ 已保存整箱 " + j.count + " 条（物料 " + j.material + " · 箱号 " + j.box + (j.model ? " · " + j.model : "") + " · " + (j.date ? fmtDate8(j.date) : "无日期") + "，托盘 " + j.tray + "）");
        resetBox();
        refreshTrayStats();
        loadRecent();
      })
      .catch(function (e2) { setStatus("保存失败：" + (e2 && e2.message)); });
  });
  function resetBox() {
    $("f-material").value = "";
    $("f-second-material").value = "";
    $("ll-second-material").hidden = true;
    $("f-ean69").value = "";
    $("f-model").value = "";
    $("f-box").value = "";
    $("f-date").value = "";
    $("f-sn").value = "";
    snList = [];
    snFromOcr = {};
    renderSnList();
    setStatus("");
  }
  $("btn-reset").addEventListener("click", resetBox);

  // ---- 69 码反查：ean → 物料；物料 → 69 码（查 Turso ean69_lookup，与 /inbound 共用） ----
  $("btn-lookup69").addEventListener("click", function () {
    var ean = $("f-ean69").value.replace(/\s+/g, "");
    var mat = $("f-material").value.replace(/\s+/g, "");
    var q = "";
    if (ean) q = "ean=" + encodeURIComponent(ean);
    else if (mat) q = "material=" + encodeURIComponent(normalizeMaterial(mat));
    else { setStatus("先填 69 码或物料编码，再点反查。"); return; }
    setStatus("正在反查…");
    fetch("/api/inbound/lookup69?" + q).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) { setStatus("反查失败：" + j.error); return; }
      if (!j.found) { setStatus("对照表里没有这条（可手动输入物料编码，保存后会自动记进对照表）。"); return; }
      if (ean) {
        $("f-material").value = j.material_code;
        setStatus("已反查出物料编码 " + j.material_code + (j.material_name ? "（" + j.material_name + "）" : "") + "。");
      } else {
        $("f-ean69").value = j.ean;
        setStatus("已反查出 69 码 " + j.ean + (j.material_name ? "（" + j.material_name + "）" : "") + "。");
      }
    }).catch(function (e) { setStatus("反查失败：" + (e && e.message)); });
  });
  $("f-material").addEventListener("input", function () {
    var v = $("f-material").value.replace(/\s+/g, "");
    if (v.length === 13 && v.indexOf("69") === 0) {
      $("f-ean69").value = v;
      $("btn-lookup69").click();
    }
  });

  // ---- 扫码：原生 BarcodeDetector 优先，ZXing 兜底；SN 连续扫，字段扫一个即关 ----
  var scanTarget = null;
  var scanReader = null;
  var scanDetector = null;
  var scanRafId = null;
  var scanStream = null;
  var scanSeen = {};
  var scanCount = 0;
  var torchOn = false;
  var FIELD_LABELS = { material: "物料编码", tray: "托盘号", box: "箱号", date: "标签日期", model: "型号" };
  var NATIVE_FORMATS = ["code_128", "code_39", "ean_13", "ean_8", "upc_a", "itf", "qr_code", "data_matrix"];
  // 外箱标签模式：扫到的条码全收下（不逐个填字段），印的字每 2 秒 OCR 累积行；
  // 停下时整批交给 BoxParser 一次解析（与 App 拍照识别同一路子）。
  var boxLabelMode = false;
  var boxLabelBarcodes = [];
  var boxLabelOcrLines = {};
  var boxOcrTimer = null;
  var boxOcrBusy = false;
  var OCR_LIVE_INTERVAL = 2000;
  function scanConstraints() {
    return { video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 }, advanced: [{ focusMode: "continuous" }] } };
  }
  function updateTorchButton() {
    var btn = $("scan-torch");
    if (btn) btn.textContent = torchOn ? "🔦 手电筒：开" : "🔦 手电筒";
  }
  function onScannedCode(code) {
    code = String(code || "").trim();
    if (!code) return;
    if (boxLabelMode) { onBoxLabelCode(code); return; }
    if (scanTarget === "sn") {
      if (scanSeen[code]) return;
      scanSeen[code] = true;
      addSn(code);
      setScanStatus("已扫 " + snList.length + " 个序列号，继续扫，扫完点「停止扫码」。");
      return;
    }
    if (scanTarget === "tray") { trayInput.value = code; trayInput.dispatchEvent(new Event("input")); }
    else if (scanTarget === "material") {
      if (/^69\d{11}$/.test(code)) { $("f-ean69").value = code; $("btn-lookup69").click(); }
      else $("f-material").value = normalizeMaterial(code);
    }
    else if (scanTarget === "box") { $("f-box").value = code; }
    else if (scanTarget === "ean69") {
      if (/^69\d{11}$/.test(code)) { $("f-ean69").value = code; $("btn-lookup69").click(); }
      else setStatus("扫到的不是 69 码（69 开头 13 位），请重新扫。");
    }
    else if (scanTarget === "date") {
      var ymd = normalizeDateRaw(code);
      if (ymd) $("f-date").value = toInputDate(ymd);
      else setStatus("扫到的不是合法日期，请重新扫。");
    }
    if (scanTarget !== "sn") stopScanner();
  }
  // 外箱标签模式：条码只收集不填字段，停下时由 BoxParser 统一分类。
  function onBoxLabelCode(code) {
    if (boxLabelBarcodes.indexOf(code) !== -1) return;
    boxLabelBarcodes.push(code);
    var c = classifyBarcode(code);
    var hint = "";
    if (/^69\d{11}$/.test(code)) hint = " → 69 码";
    else if (c && c.field === "material") hint = " → 物料编码";
    else if (/^\d{16}(-\d+)?$/.test(code)) hint = " → 箱号（16 位）";
    else if (/^(CA|PA)/i.test(code)) hint = " → 箱号/序列号候选";
    else if (c && c.field === "model") hint = " → 序列号候选";
    else if (c && c.field === "date") hint = " → 日期";
    var div = document.createElement("div");
    div.textContent = "· " + code + hint;
    $("scan-list").appendChild(div);
    setScanStatus("已扫到 " + boxLabelBarcodes.length + " 个条码、" +
      Object.keys(boxLabelOcrLines).length + " 行印的字。把标签上的码都扫一遍，扫完点「停止扫码」识别整箱。");
  }
  // 外箱标签直播 OCR：每 2 秒抓一帧，印的字按行累积（去重），停下时交给 BoxParser。
  function startBoxLiveOcr() {
    stopBoxLiveOcr();
    boxOcrBusy = false;
    boxOcrTimer = setInterval(boxLiveOcrTick, OCR_LIVE_INTERVAL);
  }
  function stopBoxLiveOcr() {
    if (boxOcrTimer) { clearInterval(boxOcrTimer); boxOcrTimer = null; }
    boxOcrBusy = false;
  }
  function boxLiveOcrTick() {
    if ($("scanner").hidden || boxOcrBusy || !boxLabelMode) return;
    var video = $("scan-video");
    if (!video || !video.videoWidth) return;
    boxOcrBusy = true;
    try {
      var canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(function (blob) {
        if (!blob) { boxOcrBusy = false; return; }
        ocrStillRaw(blob, function (ok, text) {
          boxOcrBusy = false;
          if (!ok || !text) return;
          var before = Object.keys(boxLabelOcrLines).length;
          text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).forEach(function (l) {
            boxLabelOcrLines[l] = true;
          });
          var after = Object.keys(boxLabelOcrLines).length;
          if (after !== before) renderBoxOcrLive();
        });
      }, "image/jpeg", 0.85);
    } catch (e) { boxOcrBusy = false; }
  }
  function renderBoxOcrLive() {
    var el = $("ocr-live");
    if (!el) return;
    var lines = Object.keys(boxLabelOcrLines);
    el.textContent = lines.length
      ? "OCR 已认到 " + lines.length + " 行字：\n" + lines.join("\n")
      : "";
  }
  // OCR 一张静帧，返回原始全文（不做候选提取，给 BoxParser 用）。
  function ocrStillRaw(blob, onDone) {
    getSharedOcrWorker(null).then(function (worker) {
      return worker.recognize(blob);
    }).then(function (res) {
      onDone(true, res.data.text || "");
    }).catch(function () { onDone(false, ""); });
  }
  function openBoxLabelScanner() {
    if (sharedOcrWorker) { openBoxLabelScannerReady(true); return; }
    $("scanner").hidden = false;
    $("scan-title").textContent = "扫外箱标签识别";
    $("scan-list").innerHTML = "";
    boxLabelBarcodes = [];
    boxLabelOcrLines = {};
    boxLabelMode = false;
    torchOn = false;
    updateTorchButton();
    var gen = ++scanDlGen;
    showScanDownload();
    setScanStatus("正在下载识别组件，下载完自动打开摄像头…");
    getSharedOcrWorker(scanDlLogger).then(function () {
      if (gen !== scanDlGen || $("scanner").hidden) return;
      setScanDlProgress(100, "下载完成。");
      hideScanDownload();
      openBoxLabelScannerReady(true);
    }).catch(function (e) {
      if (gen !== scanDlGen || $("scanner").hidden) return;
      setScanDlProgress(scanDlMax, "下载失败：" + ((e && e.message) || e) + "，可重试或跳过。");
      var b = $("scan-dl-btns");
      if (b) b.hidden = false;
      setScanStatus("识别组件下载失败，可点重试，或跳过直接扫码（只扫条码，不认印的字）。");
    });
  }
  function openBoxLabelScannerReady(withOcr) {
    openScanner("boxlabel", "扫外箱标签识别");
    boxLabelMode = true;
    if (withOcr) {
      setScanStatus("对着外箱标签扫：条码全收下、印的字每 2 秒认一帧。把标签上的码都扫一遍，扫完点「停止扫码」识别整箱。");
      startBoxLiveOcr();
    } else {
      setScanStatus("只扫条码模式：印的字认不了（识别组件没下下来），条码照样收。扫完点「停止扫码」。");
    }
  }
  // 停下时整批交给 BoxParser 解析并填表（与 App 拍照识别同一路子）。
  function finalizeBoxLabel() {
    var barcodes = boxLabelBarcodes.slice();
    var ocrText = Object.keys(boxLabelOcrLines).join("\n");
    boxLabelMode = false;
    if (!barcodes.length && !ocrText) {
      setStatus("没扫到条码也没认到字，请重试。");
      return;
    }
    var box = parseBoxLabel(barcodes, ocrText);
    if (!box.hasData) {
      setStatus("⚠️ 未识别到稳定结果，请换个角度重试（条码对准画面、标签印字拍清楚）。");
      return;
    }
    // 互补互查：OCR 读到的物料 ↔ 条码扫到的 69 码，哪边有就补另一边。
    if (box.materialCode) $("f-material").value = box.materialCode;
    if (box.secondMaterialCode) {
      $("ll-second-material").hidden = false;
      $("f-second-material").value = box.secondMaterialCode;
    } else {
      $("ll-second-material").hidden = true;
      $("f-second-material").value = "";
    }
    if (box.ean69) $("f-ean69").value = box.ean69;
    if (box.model) $("f-model").value = box.model;
    if (box.boxCode) $("f-box").value = box.boxCode;
    if (box.productionDate) $("f-date").value = toInputDate(box.productionDate);
    // 整箱返回的是这一箱的完整 SN 集，直接替换（旧 SN 属于上一箱，混着会错）。
    replaceSnList(box.serialNumbers, box.ocrFallbackSns);
    var tips = [];
    if (box.materialFromEan69) tips.push("🔴 商品码提供的补码：" + box.materialCode);
    if (!box.materialCode) tips.push("⚠️ 未识别到物料(SAP)，请手动输入");
    if (!box.boxCode) tips.push("⚠️ 未识别到箱号，请手动输入");
    if (!box.productionDate) tips.push("⚠️ 未识别到日期，请手动输入");
    if (!box.serialNumbers.length) tips.push("⚠️ 未识别到序列号，请手动添加");
    if (box.boxFromSn) tips.push("单台机器：箱号就是序列号，已自动填上，请核对");
    setStatus("✅ 识别完成：物料=" + (box.materialCode || "?") + " 箱号=" + (box.boxCode || "?") +
      " SN×" + box.serialNumbers.length + (tips.length ? "\n" + tips.join("\n") : ""));
    // 物料空但有条码 → 远程反查（Turso 库）。
    if (!box.materialCode && box.ean69) {
      fetch("/api/inbound/lookup69?ean=" + encodeURIComponent(box.ean69)).then(function (r) { return r.json(); }).then(function (j) {
        if (j.found && j.material_code && !$("f-material").value) {
          $("f-material").value = normalizeMaterial(j.material_code);
          setStatus("🔴 商品码提供的补码：" + $("f-material").value + "（可修改）");
        }
      }).catch(function () {});
    }
  }
  function nativeDetectLoop(video) {
    if ($("scanner").hidden) return;
    if (!scanDetector) return;
    scanDetector.detect(video).then(function (codes) {
      if (!$("scanner").hidden && codes && codes.length) {
        codes.forEach(function (c) { onScannedCode(c.rawValue); });
      }
      if (!$("scanner").hidden) scanRafId = requestAnimationFrame(function () { nativeDetectLoop(video); });
    }).catch(function () {
      if (!$("scanner").hidden) scanRafId = requestAnimationFrame(function () { nativeDetectLoop(video); });
    });
  }
  function startZxingLive(video) {
    setScanStatus("正在加载扫码库…");
    loadWithFallback(ZXING_URLS).then(function () {
      if ($("scanner").hidden) return;
      if (!window.ZXing || !ZXing.BrowserMultiFormatReader) throw new Error("扫码库未正确加载");
      var hints = new Map();
      hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [
        ZXing.BarcodeFormat.CODE_128, ZXing.BarcodeFormat.CODE_39,
        ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8,
        ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.ITF,
        ZXing.BarcodeFormat.QR_CODE, ZXing.BarcodeFormat.DATA_MATRIX,
      ]);
      hints.set(ZXing.DecodeHintType.TRY_HARDER, true);
      scanReader = new ZXing.BrowserMultiFormatReader(hints);
      setScanStatus(boxLabelMode ? "对着外箱标签扫，条码全收下，扫完点「停止扫码」。" : scanTarget === "sn" ? "请将序列号条码对准画面，扫到自动加入列表，扫完点「停止扫码」。" : "请将条码对准画面。");
      scanReader.decodeFromConstraints(scanConstraints(), video, function (result, err) {
        if ($("scanner").hidden) return;
        if (result) onScannedCode(result.getText());
      });
    }).catch(function (e) {
      setScanStatus("扫码库加载失败：" + (e && e.message) + "，可手动输入。");
    });
  }
  function openScanner(target, title) {
    scanTarget = target;
    scanSeen = {};
    scanCount = 0;
    torchOn = false;
    updateTorchButton();
    $("scanner").hidden = false;
    $("scan-title").textContent = title || "扫码";
    $("scan-list").innerHTML = "";
    setScanStatus("正在打开后置摄像头…");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanStatus("扫码不可用：当前浏览器不支持相机（需 Safari / Chrome + HTTPS）。仍可手动输入。");
      return;
    }
    if (window.BarcodeDetector) {
      navigator.mediaDevices.getUserMedia(scanConstraints()).then(function (stream) {
        scanStream = stream;
        var video = $("scan-video");
        video.srcObject = stream;
        return video.play().then(function () {
          setScanStatus(boxLabelMode ? "对着外箱标签扫，条码全收下，扫完点「停止扫码」。" : scanTarget === "sn" ? "请将序列号条码对准画面，扫到自动加入列表，扫完点「停止扫码」。" : "请将条码对准画面。");
          try {
            scanDetector = new BarcodeDetector({ formats: NATIVE_FORMATS });
            scanRafId = requestAnimationFrame(function () { nativeDetectLoop(video); });
          } catch (e) { startZxingLive(video); }
        });
      }).catch(function (e) {
        setScanStatus("相机打不开：" + (e && e.message) + "。仍可手动输入。");
      });
    } else {
      startZxingLive($("scan-video"));
    }
  }
  function stopScanner() {
    stopBoxLiveOcr();
    terminateSharedOcrWorker();
    scanDlGen++;
    hideScanDownload();
    scanDlMax = 0;
    var wasBoxLabel = boxLabelMode;
    boxLabelMode = false;
    var ocrEl = $("ocr-live");
    if (ocrEl) ocrEl.textContent = "";
    torchOn = false;
    updateTorchButton();
    if (scanRafId) { cancelAnimationFrame(scanRafId); scanRafId = null; }
    try { if (scanReader) scanReader.reset(); } catch (e) {}
    scanReader = null;
    scanDetector = null;
    if (scanStream) {
      scanStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
      scanStream = null;
    }
    var video = $("scan-video");
    if (video) {
      try {
        var s = video.srcObject;
        if (s) s.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
        video.srcObject = null;
      } catch (e) {}
    }
    $("scanner").hidden = true;
    // 外箱标签模式停下时整批解析填表（字段扫码 / SN 连续扫不走这条）。
    if (wasBoxLabel) finalizeBoxLabel();
  }
  document.querySelectorAll("[data-scan-target]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var t = btn.getAttribute("data-scan-target");
      var titles = { tray: "扫托盘号", material: "扫物料编码", box: "扫箱号", date: "扫标签日期", sn: "扫序列号", ean69: "扫 69 码" };
      openScanner(t, titles[t] || "扫码");
    });
  });
  $("scan-stop").addEventListener("click", stopScanner);
  $("scan-torch").addEventListener("click", function () {
    var video = $("scan-video");
    var stream = (video && video.srcObject) || scanStream;
    var track = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
    if (!track) { setScanStatus("摄像头还没打开，稍后再试。"); return; }
    var caps = null;
    try { caps = track.getCapabilities ? track.getCapabilities() : null; } catch (e) {}
    if (!caps || !caps.torch) { setScanStatus("这台设备/浏览器不支持手电筒。"); $("scan-torch").disabled = true; return; }
    var next = !torchOn;
    track.applyConstraints({ advanced: [{ torch: next }] }).then(function () {
      torchOn = next;
      updateTorchButton();
    }).catch(function () { setScanStatus("手电筒打不开（浏览器拒绝了）。"); });
  });
  $("btn-scan-label").addEventListener("click", openBoxLabelScanner);
  $("scan-dl-retry").addEventListener("click", function () { openBoxLabelScanner(); });
  $("scan-dl-skip").addEventListener("click", function () {
    scanDlGen++;
    hideScanDownload();
    openBoxLabelScannerReady(false);
  });
  renderSnList();

  // ---- 最近整箱：fetch JSON API ----
  function fmtDate8(s) {
    s = String(s || "");
    if (!s || s === "19000101") return "无日期";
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
  function escHtml(s) {
    return String(s ?? "").replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function showBanner(html, isErr) {
    var b = $("banner");
    if (!b) return;
    b.className = isErr ? "err" : "ok";
    b.innerHTML = html;
    b.hidden = false;
  }
  function loadRecent() {
    fetch("/api/box/list").then(function (r) {
      if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
      return r.json();
    }).then(function (j) {
      if (!j) return;
      var body = $("recent-body");
      var empty = $("recent-empty");
      if (!j.ok) { if (empty) { empty.textContent = "加载失败：" + (j.error || "未知错误"); empty.hidden = false; } return; }
      var rows = j.boxes || [];
      if (empty) empty.hidden = rows.length > 0;
      if (!body) return;
      body.innerHTML = "";
      rows.forEach(function (r) {
        var tr = document.createElement("tr");
        tr.innerHTML = "<td>" + escHtml(r.box) + "</td><td>" + escHtml(r.material) + "</td><td>" + escHtml(r.tray) + "</td><td>" + escHtml(fmtDate8(r.date)) + "</td><td class=\"num\">" + escHtml(r.sn_count) + "</td><td>" + escHtml(fmtTimeMs(r.created)) + "</td>";
        var td = document.createElement("td");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "del";
        btn.textContent = "删除";
        btn.addEventListener("click", function () {
          if (!confirm("确定删除整箱 " + r.box + "（" + r.sn_count + " 条）吗？")) return;
          fetch("/api/box/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ box: r.box }) })
            .then(function (rr) { return rr.json(); })
            .then(function (jj) {
              if (jj.ok) { showBanner("🗑 已删除整箱：" + escHtml(r.box)); loadRecent(); refreshTrayStats(); }
              else showBanner("删除失败：" + escHtml(jj.error || "未知错误"), true);
            })
            .catch(function (e) { showBanner("删除失败：" + escHtml(e && e.message), true); });
        });
        td.appendChild(btn);
        tr.appendChild(td);
        body.appendChild(tr);
      });
    }).catch(function (e) {
      var empty = $("recent-empty");
      if (empty) { empty.textContent = "加载失败：" + (e && e.message); empty.hidden = false; }
    });
  }
  loadRecent();
})();
