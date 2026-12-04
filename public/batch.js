(function () {
  // 批量清单入库前端：三段式（托盘 → 表头物料/日期 → 集成码清单），
  // 与 App ListBatchInboundActivity 同一流程；扫码/OCR 机器与 /box 同一路子
  // （原生 BarcodeDetector 优先，ZXing 兜底；Tesseract 直播 OCR）。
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
  // Tesseract 走自家镜像 + 同源本地 worker/core（与 /inbound、/box 同一路子）。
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
  function setStatus(t) { $("batch-status").textContent = t || ""; }
  function setScanStatus(t) { $("scan-status").textContent = t || ""; }

  // ---- 托盘号：整批沿用（localStorage），保存后不清空；未填前禁用扫码/保存 ----
  // 与 /inbound、/box 同一键名，三个页面共用同一托盘号。
  var TRAY_KEY = "inbound_tray";
  var trayInput = $("f-tray");
  if (!trayInput.value) {
    try { trayInput.value = localStorage.getItem(TRAY_KEY) || ""; } catch (e) {}
  }
  function updateTrayGate() {
    var hasTray = trayInput.value.trim() !== "";
    // 托盘号自己的扫码按钮不参与禁用，否则没填托盘就永远扫不了托盘号
    document.querySelectorAll("[data-scan-target]:not([data-scan-target='tray']), #btn-add-code, #btn-save, #btn-select-all, #btn-scan-header").forEach(function (b) {
      b.disabled = !hasTray;
    });
    if (!hasTray) setStatus("⚠️ 请先填写托盘号（必填），才能扫描入库");
    else if (!$("batch-status").textContent || $("batch-status").textContent.indexOf("请先填写托盘号") === 0) setStatus("");
  }
  function refreshTrayStats() {
    var tray = trayInput.value.trim();
    var el = $("tray-stats");
    if (!tray) { el.textContent = "当前托盘已保存：—"; return; }
    fetch("/api/batch/traycount?tray=" + encodeURIComponent(tray)).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) { el.textContent = "当前托盘已保存：查询失败（" + j.error + "）"; return; }
      el.textContent = "当前托盘已保存：已存箱数 " + (j.box_count || 0) + " 条 · 已存 SN 数 " + (j.sn_count || 0) + " 个（含单箱入库）";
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

  // ---- 集成码清单：逐条勾选、全选、手动加码；已保存的码保留显示但不再保存 ----
  var items = []; // { value, checked, saved }
  function isIntegratedPayload(v) { return /[,;，；]/.test(v); }
  function renderCodeList() {
    var box = $("code-list");
    box.innerHTML = "";
    items.forEach(function (it, i) {
      var row = document.createElement("div");
      row.className = "code-row" + (it.saved ? " saved" : "");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = it.checked;
      cb.disabled = it.saved;
      cb.addEventListener("change", function () { it.checked = cb.checked; updateCounts(); });
      var v = document.createElement("span");
      v.className = "v";
      v.textContent = (i + 1) + ". " + it.value;
      if (it.saved) {
        var tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = "  已保存";
        v.appendChild(tag);
      }
      if (!it.saved) {
        v.addEventListener("click", function () {
          var nv = prompt("修正集成码", it.value);
          if (nv == null) return;
          nv = String(nv).trim();
          if (!nv || nv === it.value) return;
          if (items.some(function (o) { return o.value.trim() === nv; })) { setStatus("该码已在清单中，未重复添加。"); return; }
          it.value = nv;
          renderCodeList();
          setStatus("已修正集成码。");
        });
      }
      row.appendChild(cb);
      row.appendChild(v);
      if (!it.saved) {
        var del = document.createElement("button");
        del.type = "button";
        del.textContent = "删除";
        del.addEventListener("click", function () { items.splice(i, 1); renderCodeList(); });
        row.appendChild(del);
      }
      box.appendChild(row);
    });
    updateCounts();
  }
  function updateCounts() {
    var integratedCount = items.filter(function (it) { return isIntegratedPayload(it.value.trim()); }).length;
    var savedCount = items.filter(function (it) { return it.saved; }).length;
    var pendingCount = items.filter(function (it) { return it.checked && !it.saved; }).length;
    $("code-counts").textContent = "已识别集成码 " + integratedCount + " 个 · 清单共 " + items.length + " 个码\n" +
      "已保存 " + savedCount + " 个 · 待保存 " + pendingCount + " 个";
    var btn = $("btn-save");
    btn.textContent = pendingCount > 0 ? "✅ 保存已勾选（" + pendingCount + " 个）" : "✅ 保存已勾选";
    btn.disabled = pendingCount === 0 || !trayInput.value.trim();
    var pendingItems = items.filter(function (it) { return !it.saved; });
    var allChecked = pendingItems.length > 0 && pendingItems.every(function (it) { return it.checked; });
    $("btn-select-all").textContent = allChecked ? "取消全选" : "全选";
  }
  // 手工加码（App addManualCode 同款）：已在清单的未保存码重新勾选，已保存的码不重复加。
  function addManualCode() {
    var code = $("f-code").value.trim();
    if (!code) { setStatus("请先扫描或输入集成码"); return; }
    var existing = -1;
    items.forEach(function (it, i) { if (it.value.trim() === code) existing = i; });
    if (existing >= 0) {
      if (items[existing].saved) {
        setStatus("该码已在本批保存，未重复添加。");
      } else {
        items[existing].checked = true;
        renderCodeList();
        setStatus("该码已在清单中，已重新勾选。");
      }
    } else {
      items.push({ value: code, checked: true, saved: false });
      renderCodeList();
      setStatus("已手工加入 1 个集成码。");
    }
    $("f-code").value = "";
    $("f-code").focus();
  }
  // 扫码加码（App CODES 阶段同款）：去重；疑似标签辅助码默认不勾选，留在清单里人工核对。
  function addScannedCode(code) {
    code = String(code || "").trim();
    if (!code) return;
    if (items.some(function (it) { return it.value.trim() === code; })) return;
    var material = $("f-material").value.trim();
    var isHeader = batchIsLikelyHeaderCode(code, material);
    items.push({ value: code, checked: !isHeader, saved: false });
    renderCodeList();
    var meta = items.filter(function (it) { return !it.saved && batchIsLikelyHeaderCode(it.value, material); }).length;
    setScanStatus("清单总数 " + items.length + " 个。自动勾选序列号候选，" + meta + " 个疑似辅助码默认未勾选，请核对。继续扫，扫完点「停止扫码」。");
  }
  $("btn-add-code").addEventListener("click", addManualCode);
  $("f-code").addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); addManualCode(); }
  });
  $("btn-select-all").addEventListener("click", function () {
    var pendingItems = items.filter(function (it) { return !it.saved; });
    var allChecked = pendingItems.length > 0 && pendingItems.every(function (it) { return it.checked; });
    pendingItems.forEach(function (it) { it.checked = !allChecked; });
    renderCodeList();
  });

  // ---- 保存已勾选：每集成码一行，数量 = 1；保存后清单保留本批内容，可继续逐页扫描 ----
  $("batch-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var checked = items.filter(function (it) { return it.checked && !it.saved && it.value.trim(); });
    if (checked.length === 0) { setStatus("没有待保存的已勾选集成码"); return; }
    var dateVal = $("f-date").value;
    var payload = {
      tray: trayInput.value.trim(),
      material: $("f-material").value,
      date: dateVal,
      codes: checked.map(function (it) { return it.value; }),
    };
    setStatus("正在保存…");
    fetch("/api/batch/submit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
      .then(function (r) {
        if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
        return r.json();
      })
      .then(function (j) {
        if (!j) return;
        if (!j.ok) { setStatus("保存失败：" + (j.error || "未知错误")); return; }
        checked.forEach(function (it) { it.saved = true; });
        renderCodeList();
        var dateNote = j.date ? fmtDate8(j.date) : "无日期（未填生产日期）";
        showBanner("✅ 已保存 " + j.count + " 个集成码（物料 " + j.material + " · " + dateNote + "，托盘 " + j.tray + "）");
        refreshTrayStats();
        loadRecent();
      })
      .catch(function (e2) { setStatus("保存失败：" + (e2 && e2.message)); });
  });
  $("btn-reset").addEventListener("click", function () {
    items = [];
    renderCodeList();
    setStatus("清单已清空（托盘/物料/日期保留）。");
  });

  // ---- 扫码：原生 BarcodeDetector 优先，ZXing 兜底 ----
  var scanMode = null; // tray | date | codes | header
  var scanReader = null;
  var scanDetector = null;
  var scanRafId = null;
  var scanStream = null;
  var scanSeen = {};
  var torchOn = false;
  var NATIVE_FORMATS = ["code_128", "code_39", "ean_13", "ean_8", "upc_a", "itf", "qr_code", "data_matrix"];
  // 表头模式：扫到的条码全收下（不逐个填字段），印的字每 2 秒 OCR 累积行；
  // 停下时整批交给 BatchHeaderParser 一次解析（与 App 拍照识别同一路子）。
  var headerMode = false;
  var headerBarcodes = [];
  var headerOcrLines = {};
  var headerOcrTimer = null;
  var headerOcrBusy = false;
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
    if (headerMode) { onHeaderCode(code); return; }
    if (scanMode === "codes") {
      if (scanSeen[code]) return;
      scanSeen[code] = true;
      addScannedCode(code);
      return;
    }
    if (scanMode === "tray") { trayInput.value = code; trayInput.dispatchEvent(new Event("input")); }
    else if (scanMode === "date") {
      var ymd = normalizeDateRaw(code);
      if (ymd) $("f-date").value = toInputDate(ymd);
      else setStatus("扫到的不是合法日期，请重新扫。");
    }
    if (scanMode !== "codes") stopScanner();
  }
  // 表头模式：条码只收集不填字段，停下时由 BatchHeaderParser 统一解析。
  function onHeaderCode(code) {
    if (headerBarcodes.indexOf(code) !== -1) return;
    headerBarcodes.push(code);
    var c = classifyBarcode(code);
    var hint = "";
    if (/^69\d{11}$/.test(code)) hint = " → 69 码";
    else if (c && c.field === "material") hint = " → 物料编码";
    else if (c && c.field === "date") hint = " → 日期";
    else if (/^\d{16}(-\d+)?$/.test(code)) hint = " → 箱号（16 位）";
    else if (c && c.field === "model") hint = " → 序列号候选";
    var div = document.createElement("div");
    div.textContent = "· " + code + hint;
    $("scan-list").appendChild(div);
    setScanStatus("已扫到 " + headerBarcodes.length + " 个条码、" +
      Object.keys(headerOcrLines).length + " 行印的字。把表头页上的码都扫一遍，扫完点「停止扫码」识别物料与日期。");
  }
  // 表头直播 OCR：每 2 秒抓一帧，印的字按行累积（去重），停下时交给 BatchHeaderParser。
  function startHeaderLiveOcr() {
    stopHeaderLiveOcr();
    headerOcrBusy = false;
    headerOcrTimer = setInterval(headerLiveOcrTick, OCR_LIVE_INTERVAL);
  }
  function stopHeaderLiveOcr() {
    if (headerOcrTimer) { clearInterval(headerOcrTimer); headerOcrTimer = null; }
    headerOcrBusy = false;
  }
  function headerLiveOcrTick() {
    if ($("scanner").hidden || headerOcrBusy || !headerMode) return;
    var video = $("scan-video");
    if (!video || !video.videoWidth) return;
    headerOcrBusy = true;
    try {
      var canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(function (blob) {
        if (!blob) { headerOcrBusy = false; return; }
        ocrStillRaw(blob, function (ok, text) {
          headerOcrBusy = false;
          if (!ok || !text) return;
          var before = Object.keys(headerOcrLines).length;
          text.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).forEach(function (l) {
            headerOcrLines[l] = true;
          });
          var after = Object.keys(headerOcrLines).length;
          if (after !== before) renderHeaderOcrLive();
        });
      }, "image/jpeg", 0.85);
    } catch (e) { headerOcrBusy = false; }
  }
  function renderHeaderOcrLive() {
    var el = $("ocr-live");
    if (!el) return;
    var lines = Object.keys(headerOcrLines);
    el.textContent = lines.length
      ? "OCR 已认到 " + lines.length + " 行字：\n" + lines.join("\n")
      : "";
  }
  // OCR 一张静帧，返回原始全文（不做候选提取，给 BatchHeaderParser 用）。
  function ocrStillRaw(blob, onDone) {
    getSharedOcrWorker(null).then(function (worker) {
      return worker.recognize(blob);
    }).then(function (res) {
      onDone(true, res.data.text || "");
    }).catch(function () { onDone(false, ""); });
  }
  function openHeaderScanner() {
    if (sharedOcrWorker) { openHeaderScannerReady(true); return; }
    $("scanner").hidden = false;
    $("scan-title").textContent = "扫表头识别物料 + 日期";
    $("scan-list").innerHTML = "";
    headerBarcodes = [];
    headerOcrLines = {};
    headerMode = false;
    torchOn = false;
    updateTorchButton();
    var gen = ++scanDlGen;
    showScanDownload();
    setScanStatus("正在下载识别组件，下载完自动打开摄像头…");
    getSharedOcrWorker(scanDlLogger).then(function () {
      if (gen !== scanDlGen || $("scanner").hidden) return;
      setScanDlProgress(100, "下载完成。");
      hideScanDownload();
      openHeaderScannerReady(true);
    }).catch(function (e) {
      if (gen !== scanDlGen || $("scanner").hidden) return;
      setScanDlProgress(scanDlMax, "下载失败：" + ((e && e.message) || e) + "，可重试或跳过。");
      var b = $("scan-dl-btns");
      if (b) b.hidden = false;
      setScanStatus("识别组件下载失败，可点重试，或跳过直接扫码（只扫条码，不认印的字）。");
    });
  }
  function openHeaderScannerReady(withOcr) {
    openScanner("header", "扫表头识别物料 + 日期");
    headerMode = true;
    if (withOcr) {
      setScanStatus("对着物料/日期页扫：条码全收下、印的字每 2 秒认一帧。把页上的码都扫一遍，扫完点「停止扫码」识别物料与日期。");
      startHeaderLiveOcr();
    } else {
      setScanStatus("只扫条码模式：印的字认不了（识别组件没下下来），条码照样收。扫完点「停止扫码」。");
    }
  }
  // 停下时整批交给 BatchHeaderParser 解析并填表（与 App 表头识别同一路子）。
  // 表头条码做兜底：OCR 没读到物料/日期时，用条码分类补（App 的 LabelParser.parse 兜底同款）。
  function finalizeHeader() {
    var barcodes = headerBarcodes.slice();
    var ocrText = Object.keys(headerOcrLines).join("\n");
    headerMode = false;
    if (!barcodes.length && !ocrText) {
      setStatus("没扫到条码也没认到字，请重试。");
      return;
    }
    var parsed = parseBatchHeader(ocrText);
    var material = parsed.materialCode;
    var date = parsed.productionDate;
    if (!material || !date) {
      for (var i = 0; i < barcodes.length; i++) {
        var c = batchClassifyLabelValue(barcodes[i]);
        if (!c) continue;
        if (!material && (c[0] === "material10" || c[0] === "material11" || c[0] === "material12")) material = c[1];
        if (!date && c[0] === "date") date = c[1];
        if (material && date) break;
      }
    }
    if (material) $("f-material").value = material;
    if (date) $("f-date").value = toInputDate(date);
    var status;
    if (material && date) status = "已识别：" + material + " · " + fmtDate8(date) + "（请核对）";
    else if (material) status = "已识别物料：" + material + "；请确认或补填生产日期";
    else if (date) status = "已识别日期：" + fmtDate8(date) + "；请确认或补填物料编码";
    else status = "未能可靠识别字段，请手动填写物料编码和生产日期";
    setStatus("✅ " + status + "。确认物料和日期后，扫描集成码页；日期可手动修正。");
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
      setScanStatus(headerMode ? "对着表头页扫，条码全收下，扫完点「停止扫码」。" : scanMode === "codes" ? "请将集成码对准画面，扫到自动加入清单，扫完点「停止扫码」。" : "请将条码对准画面。");
      scanReader.decodeFromConstraints(scanConstraints(), video, function (result, err) {
        if ($("scanner").hidden) return;
        if (result) onScannedCode(result.getText());
      });
    }).catch(function (e) {
      setScanStatus("扫码库加载失败：" + (e && e.message) + "，可手动输入。");
    });
  }
  function openScanner(mode, title) {
    scanMode = mode;
    scanSeen = {};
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
          setScanStatus(headerMode ? "对着表头页扫，条码全收下，扫完点「停止扫码」。" : scanMode === "codes" ? "请将集成码对准画面，扫到自动加入清单，扫完点「停止扫码」。" : "请将条码对准画面。");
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
    stopHeaderLiveOcr();
    terminateSharedOcrWorker();
    scanDlGen++;
    hideScanDownload();
    scanDlMax = 0;
    var wasHeader = headerMode;
    headerMode = false;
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
    // 表头模式停下时整批解析填表（字段扫码 / 集成码连续扫不走这条）。
    if (wasHeader) finalizeHeader();
  }
  document.querySelectorAll("[data-scan-target]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var t = btn.getAttribute("data-scan-target");
      var titles = { tray: "扫托盘号", date: "扫标签日期", codes: "扫集成码" };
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
  $("btn-scan-header").addEventListener("click", openHeaderScanner);
  $("scan-dl-retry").addEventListener("click", function () { openHeaderScanner(); });
  $("scan-dl-skip").addEventListener("click", function () {
    scanDlGen++;
    hideScanDownload();
    openHeaderScannerReady(false);
  });
  renderCodeList();

  // ---- 最近批次：fetch JSON API ----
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
    fetch("/api/batch/list").then(function (r) {
      if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
      return r.json();
    }).then(function (j) {
      if (!j) return;
      var body = $("recent-body");
      var empty = $("recent-empty");
      if (!j.ok) { if (empty) { empty.textContent = "加载失败：" + (j.error || "未知错误"); empty.hidden = false; } return; }
      var rows = j.batches || [];
      if (empty) empty.hidden = rows.length > 0;
      if (!body) return;
      body.innerHTML = "";
      rows.forEach(function (r) {
        var tr = document.createElement("tr");
        tr.innerHTML = "<td>" + escHtml(fmtTimeMs(r.created)) + "</td><td>" + escHtml(r.tray) + "</td><td>" + escHtml(r.material) + "</td><td>" + escHtml(fmtDate8(r.date)) + "</td><td class=\"num\">" + escHtml(r.code_count) + "</td>";
        var td = document.createElement("td");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "del";
        btn.textContent = "删除";
        btn.addEventListener("click", function () {
          if (!confirm("确定删除这批 " + r.code_count + " 个集成码（" + r.tray + " · " + r.material + "）吗？")) return;
          fetch("/api/batch/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ batch: r.batch }) })
            .then(function (rr) { return rr.json(); })
            .then(function (jj) {
              if (jj.ok) { showBanner("🗑 已删除一批集成码（" + escHtml(r.code_count) + " 个）"); loadRecent(); refreshTrayStats(); }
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
