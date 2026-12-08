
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
  // 候选提取（normalizeMaterial / validDate / toInputDate / normalizeDateRaw /
  // extractOcrCandidates / classifyBarcode）复用 /count 的同一份逻辑，见本页前面
  // 的独立 <script> 块（全局函数），这里不重复定义。
  // jsDelivr 国内被封，Tesseract 主库走自家镜像（anglesgirl/tessdata，
  // 由 gh.anglesya.win 供），unpkg 只作备用；worker/core 改走同源本地
  // public/tesseract/（2026-12-03：仓库手机上镜像经常打不开，importScripts
  // 拉 worker.min.js 失败，3% 卡死），语言数据仍走镜像。
  var TESS_MIRROR = "https://gh.anglesya.win/anglesgirl/tessdata/raw/main/";
  var TESS_URLS = [
    "/tesseract/tesseract.min.js",
    TESS_MIRROR + "tesseract.min.js",
    "https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js",
  ];
  var TESS_WORKER = "/tesseract/worker.min.js";
  var TESS_CORE = "/tesseract/core";
  var TESS_LANG = TESS_MIRROR + "4.0.0/";
  // OCR 共用一个 worker：语言数据（eng+chi_sim 约 30MB）只下载一次，
  // 直播每 2 秒一帧和拍照解码都复用它。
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
  // 识别组件下载遮罩：首次打开扫标签，先把 Tesseract 识别组件（库+核心+语言数据约 30MB）
  // 下载完成再开摄像头。之前是摄像头先亮、组件在后台慢慢下，画面亮着却认不到字。
  // scanDlGen 是下载代次：用户中途关掉扫码器就作废，迟到的下载完成不再把摄像头打开。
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
    if (pct < scanDlMax) pct = scanDlMax; // 进度只进不退（语言数据按文件分段报进度会回跳）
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
  // Tesseract 各阶段映射到总进度（语言数据是大头，约 30MB）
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
  function setStatus(t) { $("inbound-status").textContent = t || ""; }
  function setScanStatus(t) { $("scan-status").textContent = t || ""; }

  // ---- 托盘号：整批沿用（localStorage），保存后不清空；未填前禁用扫码/保存 ----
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
    else if (!$("inbound-status").textContent || $("inbound-status").textContent.indexOf("请先填写托盘号") === 0) setStatus("");
  }
  function refreshTrayStats() {
    var tray = trayInput.value.trim();
    var el = $("tray-stats");
    if (!tray) { el.textContent = "当前托盘已保存：—"; return; }
    fetch("/api/inbound/traycount?tray=" + encodeURIComponent(tray)).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) { el.textContent = "当前托盘已保存：查询失败（" + j.error + "）"; return; }
      el.textContent = "当前托盘已保存：已存 SN 数 " + j.sn_count + " 个";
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

  // ---- 序列号列表：去重、删行、提交时写进隐藏字段 ----
  var snList = [];
  function renderSnList() {
    var box = $("sn-list");
    box.innerHTML = "";
    snList.forEach(function (sn, i) {
      var row = document.createElement("div");
      row.className = "sn-row";
      var v = document.createElement("span");
      v.className = "v";
      v.textContent = (i + 1) + ". " + sn;
      var del = document.createElement("button");
      del.type = "button";
      del.textContent = "删除";
      del.addEventListener("click", function () { snList.splice(i, 1); renderSnList(); });
      row.appendChild(v);
      row.appendChild(del);
      box.appendChild(row);
    });
    $("btn-save").textContent = snList.length <= 1
      ? "✅ 保存入库（每 SN 一行）"
      : "✅ 保存入库（" + snList.length + " 条，共享字段）";
  }
  function addSn(raw) {
    var sn = String(raw || "").trim();
    if (!sn) return;
    if (snList.indexOf(sn) !== -1) { setStatus("序列号 " + sn + " 已在列表里（去重）。"); return; }
    snList.push(sn);
    renderSnList();
    setStatus("已加序列号 " + sn + "（共 " + snList.length + " 个）。");
  }
  $("btn-add-sn").addEventListener("click", function () {
    addSn($("f-sn").value);
    $("f-sn").value = "";
    $("f-sn").focus();
  });
  $("f-sn").addEventListener("keydown", function (e) {
    if (e.key === "Enter") { e.preventDefault(); addSn($("f-sn").value); $("f-sn").value = ""; }
  });
  // [vercel] 提交走 fetch JSON API（替代旧版表单 POST）；保存后只清空物料/日期/序列号，托盘保留。
  $("inbound-form").addEventListener("submit", function (e) {
    e.preventDefault();
    if (snList.length === 0) { setStatus("序列号不能为空（至少扫/输一个序列号）。"); return; }
    var payload = {
      tray: trayInput.value.trim(),
      material: $("f-material").value,
      ean69: $("f-ean69").value,
      model: $("f-model").value,
      date: $("f-date").value,
      sns: snList.slice(),
    };
    setStatus("正在保存…");
    fetch("/api/inbound/submit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
      .then(function (r) {
        if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
        return r.json();
      })
      .then(function (j) {
        if (!j) return;
        if (!j.ok) { setStatus("保存失败：" + (j.error || "未知错误")); return; }
        showBanner("✅ 已保存入库 " + j.count + " 条（物料 " + j.material + (j.model ? " · " + j.model : "") + " · " + (j.date ? fmtDate8(j.date) : "无日期") + "，托盘 " + j.tray + "）");
        snList = [];
        renderSnList();
        $("f-material").value = "";
        $("f-ean69").value = "";
        $("f-model").value = "";
        $("f-date").value = "";
        setStatus("");
        refreshTrayStats();
        loadRecent();
      })
      .catch(function (e2) { setStatus("保存失败：" + (e2 && e2.message)); });
  });

  // ---- 69 码反查：ean → 物料；物料 → 69 码（查 Turso ean69_lookup） ----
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
  // 物料框输满 13 位 69 码时自动反查（与 App 同一路子）
  $("f-material").addEventListener("input", function () {
    var v = $("f-material").value.replace(/\s+/g, "");
    if (v.length === 13 && v.indexOf("69") === 0) {
      $("f-ean69").value = v;
      $("btn-lookup69").click();
    }
  });

  // ---- 扫码：原生 BarcodeDetector 优先，ZXing 兜底；SN 连续扫，字段扫一个即关 ----
  // 扫标签模式（scanAutoFill）：一次扫标签，条码分类填字段、字母数字码进 SN、印的字走直播 OCR，
  // 跟 App 单条入库「直接扫标签就获得物料/序列号/日期」一个路子，不用每个字段单独扫。
  var scanTarget = null;
  var scanReader = null;
  var scanDetector = null;
  var scanRafId = null;
  var scanStream = null;
  var scanSeen = {};
  var scanCount = 0;
  var scanAutoFill = false;
  var torchOn = false;
  var FIELD_LABELS = { material: "物料编码", tray: "托盘号", date: "标签日期", model: "型号" };
  // 直播 OCR：跟 App 的 OcrPickActivity 同一个路子——每帧识别、同一值出现 3 次就判定有这个数据。
  // Tesseract 比 ML Kit 慢，每帧做不到，改成每 2 秒抓一帧 OCR（不重叠），每帧同一值最多计 1 次，3 次即确认。
  var ocrLiveHits = {};
  var ocrLiveTimer = null;
  var ocrLiveBusy = false;
  var OCR_LIVE_INTERVAL = 2000;
  var OCR_LIVE_THRESHOLD = 3;
  var NATIVE_FORMATS = ["code_128", "code_39", "ean_13", "ean_8", "upc_a", "itf", "qr_code", "data_matrix"];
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
    // 扫标签模式：条码分类填字段 / 进 SN，不走单字段目标。
    if (scanAutoFill) { onLabelScanResult(code); return; }
    if (scanTarget === "sn") {
      if (scanSeen[code]) return;
      scanSeen[code] = true;
      addSn(code);
      setScanStatus("已扫 " + snList.length + " 个序列号，继续扫，扫完点「停止扫码」。");
      return;
    }
    // 字段目标：扫一个即填入并关闭
    if (scanTarget === "tray") { trayInput.value = code; trayInput.dispatchEvent(new Event("input")); }
    else if (scanTarget === "material") {
      if (/^69\d{11}$/.test(code)) { $("f-ean69").value = code; $("btn-lookup69").click(); }
      else $("f-material").value = normalizeMaterial(code);
    }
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
  // 扫标签模式的条码处理：分类填字段。69 码填 ean69 并反查物料；10/12 位数字填物料；
  // 8 位合法日期填日期；字母数字混排的条码——用户标签上这是序列号（型号只印字、不出条码）——进 SN 列表；
  // 16 位箱号不进 SN。托盘不从标签填（托盘整批手动填）。
  function onLabelScanResult(code) {
    if (scanSeen[code]) return;
    scanSeen[code] = true;
    var c = classifyBarcode(code);
    if (!c) return;
    if (navigator.vibrate) { try { navigator.vibrate(80); } catch (e) {} }
    scanCount++;
    var div = document.createElement("div");
    var log = "";
    if (/^69\d{11}$/.test(code)) {
      $("f-ean69").value = code;
      $("btn-lookup69").click();
      log = "✓ " + code + " → 69 码（正在反查物料）";
    } else if (c.field === "material") {
      $("f-material").value = c.fill;
      log = "✓ " + c.value + " → 物料编码";
    } else if (c.field === "date") {
      $("f-date").value = c.fill;
      log = "✓ " + c.value + " → 标签日期";
    } else if (c.field === "tray") {
      log = "· " + c.value + " → 托盘号（标签上的托盘不自动填，托盘整批手动填）";
    } else if (c.field === "model") {
      addSn(c.value);
      log = "✓ " + c.value + " → 序列号";
    } else {
      log = "· " + c.value + "（" + (c.note || "未识别") + "，未填入）";
    }
    div.textContent = log;
    $("scan-list").appendChild(div);
    setScanStatus("已扫到 " + scanCount + " 个。" + labelFillStatus());
    maybeAutoStop();
  }
  function openLabelScanner() {
    if (sharedOcrWorker) { openLabelScannerReady(true); return; }
    // 识别组件还没就绪：先下载，摄像头先不开，下载完再开。
    $("scanner").hidden = false;
    $("scan-title").textContent = "扫标签识别";
    $("scan-list").innerHTML = "";
    scanCount = 0;
    scanSeen = {};
    scanAutoFill = false;
    torchOn = false;
    updateTorchButton();
    var gen = ++scanDlGen;
    showScanDownload();
    setScanStatus("正在下载识别组件，下载完自动打开摄像头…");
    getSharedOcrWorker(scanDlLogger).then(function () {
      if (gen !== scanDlGen || $("scanner").hidden) return; // 用户已关掉，不再开摄像头
      setScanDlProgress(100, "下载完成。");
      hideScanDownload();
      openLabelScannerReady(true);
    }).catch(function (e) {
      if (gen !== scanDlGen || $("scanner").hidden) return;
      setScanDlProgress(scanDlMax, "下载失败：" + ((e && e.message) || e) + "，可重试或跳过。");
      var b = $("scan-dl-btns");
      if (b) b.hidden = false;
      setScanStatus("识别组件下载失败，可点重试，或跳过直接扫码（只扫条码，不认印的字）。");
    });
  }
  function openLabelScannerReady(withOcr) {
    openScanner("label", "扫标签识别");
    if (withOcr) {
      setScanStatus("对着标签扫：条码分类填物料/序列号/日期/69 码；印的字直播 OCR 每 2 秒认一帧，同一值出现 3 次就自动填入。填完点「停止扫码」去保存。");
      startLiveOcr();
    } else {
      setScanStatus("只扫条码模式：条码分类填物料/序列号/日期/69 码；印的字认不了（识别组件没下下来），可手动输入。填完点「停止扫码」去保存。");
    }
  }
  // 直播 OCR 循环：每 2 秒抓当前视频帧跑一次 OCR，同一值出现 3 次即确认并自动填表。
  function startLiveOcr() {
    stopLiveOcr();
    ocrLiveHits = {};
    ocrLiveBusy = false;
    var el = $("ocr-live");
    if (el) el.textContent = "OCR 识别中…对着标签停几秒，认到的字会显示在这里。";
    ocrLiveTimer = setInterval(liveOcrTick, OCR_LIVE_INTERVAL);
  }
  function stopLiveOcr() {
    if (ocrLiveTimer) { clearInterval(ocrLiveTimer); ocrLiveTimer = null; }
    ocrLiveBusy = false;
  }
  function liveOcrTick() {
    if ($("scanner").hidden || ocrLiveBusy || !scanAutoFill) return;
    var video = $("scan-video");
    if (!video || !video.videoWidth) return;
    ocrLiveBusy = true;
    try {
      var canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(function (blob) {
        if (!blob) { ocrLiveBusy = false; return; }
        ocrStillBlob(blob, function (ok, cands) {
          ocrLiveBusy = false;
          if (!ok) {
            var el = $("ocr-live");
            if (el) el.textContent = "OCR 未启动：识别库加载失败或识别不到文字，可手动输入。";
            return;
          }
          if (!cands || !cands.length) return;
          // 每帧同一值最多计 1 次；首次达到 3 次才确认并自动填表。
          cands.forEach(function (c) {
            if (!c.field || !c.fill) return;
            var key = c.field + "|" + c.fill;
            var prev = ocrLiveHits[key] || 0;
            ocrLiveHits[key] = prev + 1;
            if (ocrLiveHits[key] !== OCR_LIVE_THRESHOLD) return;
            // 托盘不从标签填；其余字段按名填入（物料/日期/型号）。
            // 先确认的值为准：后到的候选（常是误读变体）不再覆盖已填的字段，
            // 否则 "1A" 这类垃圾攒够 3 次会把已确认的正确型号顶掉。
            if (c.field === "tray") return;
            var input = document.querySelector('input[name="' + c.field + '"]');
            if (input && !input.value) input.value = c.fill;
            maybeAutoStop();
          });
          renderOcrLive();
          var s = labelFillStatus();
          if (s) setScanStatus(s);
        }, true);
      }, "image/jpeg", 0.85);
    } catch (e) { ocrLiveBusy = false; }
  }
  // 扫标签模式：物料编码填上、且至少扫到 1 个序列号，就自动停掉扫码器，不用手动点停止。
  // 日期读不到的标签仍可手动停，停后日期手输。
  function maybeAutoStop() {
    if (!scanAutoFill) return;
    var m = $("f-material");
    if (m && m.value && snList.length >= 1) stopScanner();
  }
  // 直播 OCR 实时读数：把每帧认到的值和出现次数直接显示出来，OCR 是不是在跑、认到什么、
  // 差几次确认，一眼能看到，不再是黑盒。达到 3 次的标 ✓。
  function renderOcrLive() {
    var el = $("ocr-live");
    if (!el) return;
    var names = { material: "物料", date: "日期", model: "型号", tray: "托盘" };
    var entries = Object.keys(ocrLiveHits).map(function (key) {
      var parts = key.split("|");
      return { field: parts[0], value: parts[1], hits: ocrLiveHits[key] };
    });
    if (!entries.length) { el.textContent = ""; return; }
    // 只显示出现 ≥2 次的候选：1 次的多半是误读碎片，列出来全是噪音；
    // 一个 ≥2 次的都没有时才全显示（说明 OCR 在跑但还不稳定）。
    var shown = entries.filter(function (e) { return e.hits >= 2; });
    if (!shown.length) shown = entries;
    shown.sort(function (a, b) {
      var ac = a.hits >= OCR_LIVE_THRESHOLD ? 1 : 0;
      var bc = b.hits >= OCR_LIVE_THRESHOLD ? 1 : 0;
      if (bc !== ac) return bc - ac;
      return b.hits - a.hits;
    });
    el.textContent = "OCR 识别中：\n" + shown.slice(0, 8).map(function (e) {
      return (names[e.field] || e.field) + " " + e.value + "（" + e.hits + " 次" + (e.hits >= OCR_LIVE_THRESHOLD ? " ✓ 已确认" : "") + "）";
    }).join("\n");
  }
  function labelFillStatus() {
    var filled = [];
    var names = { material: "物料编码", date: "标签日期", model: "型号", ean69: "69 码" };
    ["material", "date", "model"].forEach(function (f) {
      var input = document.querySelector('input[name="' + f + '"]');
      if (input && input.value) filled.push(names[f]);
    });
    if ($("f-ean69") && $("f-ean69").value) filled.push(names.ean69);
    if (snList.length) filled.push("序列号 " + snList.length + " 个");
    return filled.length ? "已填入：" + filled.join("、") + "。继续扫可补其余字段，填完点「停止扫码」。" : "";
  }
  // OCR 一张静帧：读印的料号/日期/型号，候选回传给 liveOcrTick 计帧数，3 帧即确认再填。
  function ocrStillBlob(blob, onDone, live) {
    getSharedOcrWorker(live ? function (m) {
      // 直播时把语言数据下载进度写进读数区，让用户知道是在下载、不是卡死。
      if (m.status === "loading language traineddata") {
        var el = $("ocr-live");
        if (el) el.textContent = "正在下载语言数据（首次约 30MB）" + (m.progress != null ? " " + Math.round(m.progress * 100) + "%" : "") + "…";
      }
    } : null).then(function (worker) {
      return worker.recognize(blob);
    }).then(function (res) {
      var text = res.data.text;
      var cands = extractOcrCandidates(text);
      if (!cands.length) { onDone(false, []); return; }
      onDone(true, cands);
    }).catch(function () { onDone(false, []); });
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
      setScanStatus(scanTarget === "sn" ? "请将序列号条码对准画面，扫到自动加入列表，扫完点「停止扫码」。" : scanTarget === "label" ? "对着标签扫：条码分类填物料/序列号/日期/69 码；印的字直播 OCR 自动填。填完点「停止扫码」。" : "请将条码对准画面。");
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
    scanAutoFill = (target === "label");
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
          setScanStatus(scanTarget === "sn" ? "请将序列号条码对准画面，扫到自动加入列表，扫完点「停止扫码」。" : scanTarget === "label" ? "对着标签扫：条码分类填物料/序列号/日期/69 码；印的字直播 OCR 自动填。填完点「停止扫码」。" : "请将条码对准画面。");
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
    stopLiveOcr();
    terminateSharedOcrWorker();
    scanDlGen++; // 作废还在下的那次，迟到完成不再把摄像头打开
    hideScanDownload();
    scanDlMax = 0;
    scanAutoFill = false;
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
  }
  document.querySelectorAll("[data-scan-target]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var t = btn.getAttribute("data-scan-target");
      var titles = { tray: "扫托盘号", material: "扫物料编码", date: "扫标签日期", sn: "扫序列号", ean69: "扫 69 码" };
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
  $("btn-scan-label").addEventListener("click", openLabelScanner);
  $("scan-dl-retry").addEventListener("click", function () { openLabelScanner(); });
  $("scan-dl-skip").addEventListener("click", function () {
    scanDlGen++; // 作废还在下的那次，迟到完成不再重复开摄像头
    hideScanDownload();
    openLabelScannerReady(false);
  });
  renderSnList();

  // ---- [vercel] 提交与最近列表：fetch JSON API（替代旧版表单 POST + 服务端渲染） ----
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
    fetch("/api/inbound/list").then(function (r) {
      if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
      return r.json();
    }).then(function (j) {
      if (!j) return;
      var body = $("recent-body");
      var empty = $("recent-empty");
      if (!j.ok) { if (empty) { empty.textContent = "加载失败：" + (j.error || "未知错误"); empty.hidden = false; } return; }
      var rows = j.records || [];
      if (empty) empty.hidden = rows.length > 0;
      if (!body) return;
      body.innerHTML = "";
      rows.forEach(function (r) {
        var tr = document.createElement("tr");
        tr.innerHTML = "<td>" + escHtml(r.sn) + "</td><td>" + escHtml(r.material) + "</td><td>" + escHtml(r.tray) + "</td><td>" + escHtml(fmtDate8(r.date)) + "</td><td class=\"num\">" + escHtml(r.qty) + "</td><td>" + escHtml(fmtTimeMs(r.created)) + "</td>";
        var td = document.createElement("td");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "del";
        btn.textContent = "删除";
        btn.addEventListener("click", function () {
          if (!confirm("确定删除序列号 " + r.sn + " 吗？")) return;
          fetch("/api/inbound/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sn: r.sn }) })
            .then(function (rr) { return rr.json(); })
            .then(function (jj) {
              if (jj.ok) { showBanner("🗑 已删除序列号：" + escHtml(r.sn)); loadRecent(); refreshTrayStats(); }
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
