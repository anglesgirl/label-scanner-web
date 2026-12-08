// /count 页识别工具：扫码（ZXing）+ 拍照识别（Tesseract.js）+ 多选候选填入。
// 识别库全部懒加载（点按钮时才从 CDN 拉），不拖首屏；识别结果只填物料/托盘/日期/型号，绝不填数量。
(function () {
  var FIELD_LABELS = { material: "物料编码", tray: "托盘号", date: "标签日期", model: "型号" };
  var ZXING_URLS = [
    "https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js",
    "https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js",
  ];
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
  // 之前 ocrStillBlob/runOcr 每次都新建 worker、重新下载语言数据，
  // 仓库弱网下第一帧就卡死，OCR 永远不出结果；而且旧代码引用的
  // TESS_LANG 从未定义（langPath 是 undefined），jsdelivr 镜像根本没用上。
  // 2026-12-01：jsDelivr 国内被封，主库/语言数据改走自家镜像 anglesgirl/tessdata
  //（gh.anglesya.win）；2026-12-03：worker/core 改走同源本地 public/tesseract/，
  // 仓库手机上镜像经常打不开，importScripts 拉 worker.min.js 失败会 3% 卡死。
  var sharedOcrWorker = null;
  var sharedOcrWorkerPromise = null;
  function getSharedOcrWorker(onProgress) {
    if (sharedOcrWorker) return Promise.resolve(sharedOcrWorker);
    if (sharedOcrWorkerPromise) return sharedOcrWorkerPromise;
    sharedOcrWorkerPromise = loadWithFallback(TESS_URLS).then(function () {
      if (!window.Tesseract) throw new Error("识别库未正确加载");
      // worker/core 走同源本地，langPath 走镜像：Tesseract 默认从 jsDelivr 拉
      // worker 与 core，国内被封会卡住，须显式覆盖。
      var opts = { langPath: TESS_LANG, workerPath: TESS_WORKER, corePath: TESS_CORE };
      if (onProgress) opts.logger = onProgress;
      return Tesseract.createWorker("eng+chi_sim", 1, opts).catch(function () {
        return Tesseract.createWorker("eng+chi_sim", 1, onProgress ? { logger: onProgress } : {});
      });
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
    var w = sharedOcrWorker;
    sharedOcrWorker = null;
    sharedOcrWorkerPromise = null;
    if (w) { try { w.terminate(); } catch (e) {} }
  }

  function $(id) { return document.getElementById(id); }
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

  // ---------------- 多选候选 ----------------
  var candidates = []; // { field, value, fill, source, note, recommended, checked, target }
  function addCandidates(list) {
    var added = 0;
    list.forEach(function (c) {
      if (!c || !c.value) return;
      var dup = candidates.some(function (x) { return x.field === c.field && x.value === c.value; });
      if (dup) return;
      candidates.push({
        field: c.field, value: c.value, fill: c.fill || c.value,
        source: c.source, note: c.note || "",
        checked: !!c.recommended, target: c.field || "",
      });
      added++;
    });
    if (candidates.length > 40) candidates = candidates.slice(-40);
    renderCandidates();
    if (candidates.length > 0) $("cand-panel").hidden = false;
    return added;
  }
  function renderCandidates() {
    var list = $("cand-list");
    list.innerHTML = "";
    candidates.forEach(function (c, i) {
      var row = document.createElement("label");
      row.className = "cand";
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!c.checked;
      cb.onchange = function () { c.checked = cb.checked; };
      var tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = c.field ? FIELD_LABELS[c.field] : "无对应字段";
      var val = document.createElement("span");
      val.className = "val";
      val.textContent = c.value;
      var src = document.createElement("span");
      src.className = "src";
      src.textContent = c.source === "scan" ? "扫码" : "拍照";
      var sel = document.createElement("select");
      var opts = [["material", "物料编码"], ["tray", "托盘号"], ["date", "标签日期"], ["model", "型号"], ["", "不填入"]];
      opts.forEach(function (o) {
        var op = document.createElement("option");
        op.value = o[0];
        op.textContent = o[1];
        if (c.target === o[0]) op.selected = true;
        sel.appendChild(op);
      });
      sel.onchange = function () { c.target = sel.value; };
      var note = document.createElement("span");
      note.className = "note";
      note.textContent = c.note || "";
      row.appendChild(cb);
      row.appendChild(tag);
      row.appendChild(val);
      row.appendChild(src);
      row.appendChild(sel);
      row.appendChild(note);
      list.appendChild(row);
    });
  }
  function applyCandidates() {
    var filled = {};
    var skipped = [];
    var done = [];
    candidates.forEach(function (c) {
      if (!c.checked) return;
      if (!c.target) return;
      if (filled[c.target]) { skipped.push(c.value + "（" + FIELD_LABELS[c.target] + "已有值）"); return; }
      var input = document.querySelector('input[name="' + c.target + '"]');
      if (!input) return;
      input.value = c.fill || c.value;
      filled[c.target] = c.value;
      done.push(FIELD_LABELS[c.target] + " " + (c.fill || c.value));
    });
    var msg = "";
    if (done.length) msg += "已填入：" + done.join("、") + "。请核对后再点「加入清点」。";
    if (skipped.length) msg += " 跳过： " + skipped.join("、") + "。";
    if (!done.length && !skipped.length) msg = "没有勾选可填入的候选。";
    $("cand-msg").textContent = msg;
  }
  $("cand-apply").addEventListener("click", applyCandidates);
  $("cand-clear").addEventListener("click", function () {
    candidates = [];
    renderCandidates();
    $("cand-panel").hidden = true;
    $("cand-msg").textContent = "";
  });

  // ---------------- 扫码（三层：原生 BarcodeDetector 直播 → ZXing 直播 → 拍照解码） ----------------
  // 只用 ZXing 解直播画面不靠谱：手机浏览器默认不对焦、帧又小又糊，条码在画面里也解不出来，
  // 上一版加了分辨率+连续对焦还是扫不到。改成三层：
  // ① 原生 BarcodeDetector 直播解（Chrome 自带，走系统硬件解码，最稳）；
  // ② 没有原生接口的浏览器走 ZXing 直播解兜底；
  // ③ 直播都扫不到时点「拍照解码」：ImageCapture 拍一张高清静帧（拍照会触发自动对焦），再解。
  var scanReader = null;      // ZXing 兜底
  var scanDetector = null;    // 原生 BarcodeDetector
  var scanRafId = null;       // 原生检测循环
  var scanStream = null;      // 当前摄像头流（原生路径自管）
  var scanCount = 0;
  var scanNoResultTimer = null;
  var scanCaptureBusy = false;
  var scanSeen = {}; // 本次打开扫码器内已扫过的码值；同一码只列一次、只计一次。
  // 之前是 2 秒去重：用户对着同一张标签多停 2 秒，同一个码又会再列一次，刷屏。
  // 改成本次打开内去重（关掉重开才清零）：同一张标签的码只列一次；
  // 下一托盘要重扫同一物料时，关掉重开扫码器即可（提交后本来就要关掉输数量）。
  var scanAutoFill = false; // 扫标签模式：扫到的码按字段自动填入表单（物料/日期/型号/托盘），不是只进候选。
  // 直播 OCR：跟 App 的 OcrPickActivity 同一个路子——每帧识别、同一值出现 3 次就判定有这个数据。
  // Tesseract 比 ML Kit 慢，每帧做不到，改成每 2 秒抓一帧 OCR（不重叠），每帧同一值最多计 1 次，3 次即确认。
  var ocrLiveHits = {}; // 字段|归一化值 → 出现帧数
  var ocrLiveTimer = null;
  var ocrLiveBusy = false;
  var OCR_LIVE_INTERVAL = 2000;
  var OCR_LIVE_THRESHOLD = 3;
  function setScanStatus(t) { $("scan-status").textContent = t; }
  function scanErrorText(e) {
    var n = (e && e.name) || "";
    if (n === "NotAllowedError") return "未允许相机权限，请在浏览器设置里允许相机后重试";
    if (n === "NotFoundError") return "没找到摄像头";
    if (n === "NotReadableError") return "摄像头被其他应用占用";
    if (n === "SecurityError") return "需要 HTTPS 才能用相机";
    if (n === "NotSupportedError") return "当前浏览器不支持相机扫码，请用 Safari / Chrome";
    return (e && e.message) || "未知错误";
  }
  var NATIVE_FORMATS = ["code_128", "code_39", "ean_13", "ean_8", "upc_a", "itf", "qr_code", "data_matrix"];
  function scanConstraints() {
    return {
      video: {
        facingMode: "environment",
        width: { ideal: 1280 },
        height: { ideal: 720 },
        advanced: [{ focusMode: "continuous" }],
      },
    };
  }
  function openScanner(hint) {
    $("scanner").hidden = false;
    $("scan-title").textContent = hint || "扫码";
    $("scan-list").innerHTML = "";
    scanCount = 0;
    scanCaptureBusy = false;
    scanSeen = {};
    scanAutoFill = false; // 单字段扫码只进候选，不自动填表。
    torchOn = false;
    updateTorchButton();
    var torchBtn = $("scan-torch");
    if (torchBtn) torchBtn.disabled = false;
    setScanStatus("正在打开后置摄像头…");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setScanStatus("扫码不可用：当前浏览器不支持相机（需 Safari / Chrome + HTTPS）。仍可手动输入。");
      return;
    }
    // 原生 BarcodeDetector 优先：Chrome 自带，最稳。没有才走 ZXing 直播。
    if (window.BarcodeDetector) {
      navigator.mediaDevices.getUserMedia(scanConstraints()).then(function (stream) {
        scanStream = stream;
        var video = $("scan-video");
        video.srcObject = stream;
        return video.play().then(function () {
          setScanStatus("请将条码对准画面，扫到后会列在下方，继续扫多个，最后点「停止扫码」去勾选填入。");
          try {
            scanDetector = new BarcodeDetector({ formats: NATIVE_FORMATS });
            scanRafId = requestAnimationFrame(function () { nativeDetectLoop(video); });
          } catch (e) { startZxingLive(video); }
          armNoResultHint();
        });
      }).catch(function (e) {
        setScanStatus("相机打不开：" + scanErrorText(e) + "。仍可手动输入。");
      });
    } else {
      startZxingLive($("scan-video"));
    }
  }
  // 手电筒：仓库光线暗时照亮标签。走 MediaStreamTrack.applyConstraints 的 torch，
  // 须后置摄像头支持；不支持的设备/浏览器点按会提示并禁用按钮。关扫码器时灯随轨道停掉。
  var torchOn = false;
  function updateTorchButton() {
    var btn = $("scan-torch");
    if (!btn) return;
    btn.textContent = torchOn ? "🔦 手电筒：开" : "🔦 手电筒";
  }
  function getTorchTrack() {
    var video = $("scan-video");
    var stream = (video && video.srcObject) || scanStream;
    return stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
  }
  function toggleTorch() {
    var track = getTorchTrack();
    if (!track) { setScanStatus("摄像头还没打开，稍后再试。"); return; }
    var caps = null;
    try { caps = track.getCapabilities ? track.getCapabilities() : null; } catch (e) {}
    if (!caps || !caps.torch) {
      setScanStatus("这台设备/浏览器不支持手电筒。");
      var btn = $("scan-torch");
      if (btn) btn.disabled = true;
      return;
    }
    var next = !torchOn;
    track.applyConstraints({ advanced: [{ torch: next }] }).then(function () {
      torchOn = next;
      updateTorchButton();
    }).catch(function () {
      setScanStatus("手电筒打不开（浏览器拒绝了）。");
    });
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
  function openLabelScanner() {
    if (sharedOcrWorker) { openLabelScannerReady(true); return; }
    // 识别组件还没就绪：先下载，摄像头先不开，下载完再开。
    $("scanner").hidden = false;
    $("scan-title").textContent = "扫标签识别";
    $("scan-list").innerHTML = "";
    scanCount = 0;
    scanCaptureBusy = false;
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
    openScanner("扫标签识别");
    scanAutoFill = true;
    if (withOcr) {
      setScanStatus("对着标签扫：条码扫到的物料编码、标签日期、型号会自动填入下方表单；印的字直播 OCR 每 2 秒认一帧，同一值出现 3 次就自动填入。填完点「停止扫码」去输数量。");
      startLiveOcr();
    } else {
      setScanStatus("只扫条码模式：条码扫到的物料编码、标签日期、型号会自动填入下方表单；印的字认不了（识别组件没下下来），可手动输入。填完点「停止扫码」去输数量。");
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
            if (el) el.textContent = "OCR 未启动：识别库加载失败或识别不到文字，可点「拍照解码」再试一次，或手动输入。";
            return;
          }
          if (!cands || !cands.length) return;
          // 每帧同一值最多计 1 次；首次达到 3 次才确认：进候选列表并自动填表。
          // 未确认的误读变体不进列表，候选列表就不会被刷爆。
          cands.forEach(function (c) {
            if (!c.field || !c.fill) return;
            var key = c.field + "|" + c.fill;
            var prev = ocrLiveHits[key] || 0;
            ocrLiveHits[key] = prev + 1;
            if (ocrLiveHits[key] !== OCR_LIVE_THRESHOLD) return;
            var confirmed = {
              field: c.field, value: c.value, fill: c.fill, source: c.source,
              note: (c.note ? c.note + "；" : "") + "多次命中 · " + OCR_LIVE_THRESHOLD + " 次",
              recommended: true,
            };
            addCandidates([confirmed]);
            var input = document.querySelector('input[name="' + c.field + '"]');
            // 先确认的值为准：后到的候选（常是误读变体）不再覆盖已填的字段，
            // 否则 "1A" 这类垃圾攒够 3 次会把已确认的正确型号顶掉。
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
  // 扫标签模式：物料编码和标签日期都填上了，就自动停掉扫码器，不用手动点停止。
  // 型号是可选的，不等它；日期读不到的标签仍需手动停。
  function maybeAutoStop() {
    if (!scanAutoFill) return;
    var m = document.querySelector('input[name="material"]');
    var d = document.querySelector('input[name="date"]');
    if (m && m.value && d && d.value) stopScanner();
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
    var names = { material: "物料编码", date: "标签日期", model: "型号", tray: "托盘号" };
    ["material", "date", "model", "tray"].forEach(function (f) {
      var input = document.querySelector('input[name="' + f + '"]');
      if (input && input.value) filled.push(names[f]);
    });
    return filled.length ? "已填入：" + filled.join("、") + "。继续扫可补其余字段，填完点「停止扫码」。" : "";
  }
  // OCR 一张静帧：读印的料号/日期/型号，候选进列表。
  // live=false（拍照解码）：推荐的立即自动填表；live=true（直播 OCR）：不立即填，
  // 只把候选回传给 liveOcrTick 计帧数，3 帧即确认再填（跟 App 每帧识别、3 次判定一个路子）。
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
      if (!live) {
        // 拍照解码：候选一次进列表，推荐的立即自动填表。
        // 先确认的值为准：已有值的字段不再被覆盖（条码扫到的优先）。
        addCandidates(cands);
        if (scanAutoFill) {
          cands.forEach(function (c) {
            if (!c.recommended || !c.field || !c.fill) return;
            var input = document.querySelector('input[name="' + c.field + '"]');
            if (input && !input.value) input.value = c.fill;
          });
        }
      }
      // 直播 OCR（live=true）：候选不直接进列表，只回传给 liveOcrTick 计帧数，
      // 达到 3 次才确认进列表并填表，否则 OCR 每次误读的不同变体都会把候选列表刷爆。
      onDone(true, cands);
    }).catch(function () { onDone(false, []); });
  }
  function nativeDetectLoop(video) {
    if (!scanDetector || $("scanner").hidden) return;
    scanDetector.detect(video).then(function (codes) {
      if (codes && codes.length) {
        codes.forEach(function (c) { if (c.rawValue) onScanResult(c.rawValue); });
      }
    }).catch(function () {}).finally(function () {
      if (scanDetector && !$("scanner").hidden) {
        scanRafId = requestAnimationFrame(function () { nativeDetectLoop(video); });
      }
    });
  }
  // ZXing 直播兜底：让 ZXing 自己管流（decodeFromConstraints 内部 getUserMedia）。
  function startZxingLive(video) {
    setScanStatus("正在加载扫码库…");
    loadWithFallback(ZXING_URLS).then(function () {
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
      setScanStatus("请将条码对准画面，扫到后会列在下方，继续扫多个，最后点「停止扫码」去勾选填入。");
      scanReader.decodeFromConstraints(
        scanConstraints(),
        video,
        function (result, err) { if (result) onScanResult(result.getText()); }
      ).catch(function (e) { setScanStatus("相机打不开：" + scanErrorText(e) + "。仍可手动输入。"); });
      armNoResultHint();
    }).catch(function (e) {
      setScanStatus("扫码不可用：" + scanErrorText(e) + "。仍可手动输入。");
    });
  }
  function armNoResultHint() {
    if (scanNoResultTimer) clearTimeout(scanNoResultTimer);
    scanNoResultTimer = setTimeout(function () {
      if (scanCount === 0 && !$("scanner").hidden) {
        setScanStatus("还在扫描…没扫到的话点「拍照解码」拍一张试试（条码 + 印的字一起认），或把条码靠近一点、对准画面中央、保持稳定。");
      }
    }, 8000);
  }
  // 拍照解码：ImageCapture 拍高清静帧（拍照会触发自动对焦），原生解不到再用 ZXing 解静帧；
  // 不支持 ImageCapture 就退回从直播画面截一帧解。
  // 拍照识别：拍一张高清静帧，条码 + 印的字一起认。
  // 直播只能解条码，标签上印的料号/日期（没条码、只有印字）读不到，OCR 没出来就是这个原因。
  // 点「拍照解码」后，静帧既解条码也跑 OCR，印的字按多次匹配进候选，扫标签模式下推荐的自动填表。
  function captureDecode() {
    if (scanCaptureBusy || $("scanner").hidden) return;
    scanCaptureBusy = true;
    var video = $("scan-video");
    setScanStatus("正在拍照识别（条码 + 印的字）…");
    function decodeBlob(blob) {
      var img = new Image();
      img.onload = function () {
        // 条码解码（快）与 OCR（慢）并行；都完事才解忙。
        var pending = 2;
        var barcodeOk = false;
        var ocrOk = false;
        function doneOne() {
          pending--;
          if (pending > 0) return;
          scanCaptureBusy = false;
          if (!barcodeOk && !ocrOk) {
            setScanStatus("这张没解出来：把条码靠近一点、对准画面中央再拍一次，或直接手动输入。");
          } else if (scanAutoFill) {
            var s = labelFillStatus();
            if (s) setScanStatus(s);
          }
        }
        function finishBarcode(ok) { barcodeOk = !!ok; doneOne(); }
        // --- 条码 ---
        if (window.BarcodeDetector) {
          try {
            new BarcodeDetector({ formats: NATIVE_FORMATS }).detect(img).then(function (codes) {
              if (codes && codes.length && codes[0].rawValue) { onScanResult(codes[0].rawValue); finishBarcode(true); }
              else decodeStillWithZxing(img, finishBarcode);
            }).catch(function () { decodeStillWithZxing(img, finishBarcode); });
          } catch (e) { decodeStillWithZxing(img, finishBarcode); }
        } else {
          decodeStillWithZxing(img, finishBarcode);
        }
        // --- OCR 印的字 ---
        ocrStillBlob(blob, function (ok) { ocrOk = !!ok; doneOne(); });
      };
      img.onerror = function () { scanCaptureBusy = false; setScanStatus("拍照失败，请重试或手动输入。"); };
      img.src = URL.createObjectURL(blob);
    }
    function decodeStillWithZxing(img, finish) {
      loadWithFallback(ZXING_URLS).then(function () {
        if (!window.ZXing || !ZXing.BrowserMultiFormatReader) throw new Error("扫码库未正确加载");
        var reader = new ZXing.BrowserMultiFormatReader();
        return reader.decodeFromImage(img).then(function (res) {
          if (res) { onScanResult(res.getText()); finish(true); } else finish(false);
        });
      }).catch(function () { finish(false); });
    }
    try {
      var stream = video.srcObject || scanStream;
      var track = stream && stream.getVideoTracks ? stream.getVideoTracks()[0] : null;
      if (window.ImageCapture && track) {
        new ImageCapture(track).takePhoto().then(decodeBlob).catch(function () {
          decodeVideoFrame(video, decodeBlob);
        });
        return;
      }
    } catch (e) {}
    decodeVideoFrame(video, decodeBlob);
  }
  function decodeVideoFrame(video, decodeBlob) {
    try {
      var canvas = document.createElement("canvas");
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
      canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(function (blob) {
        if (blob) decodeBlob(blob);
        else { scanCaptureBusy = false; setScanStatus("截帧失败，请重试或手动输入。"); }
      }, "image/jpeg", 0.92);
    } catch (e) {
      scanCaptureBusy = false;
      setScanStatus("截帧失败，请重试或手动输入。");
    }
  }
  function onScanResult(text) {
    // 本次打开内去重：同一码只列一次、只计一次。直播每帧都解到同一个码，
    // 2 秒去重不够（对着标签停几秒就又列一次）；关掉重开扫码器才清零。
    if (scanSeen[text]) return;
    scanSeen[text] = true;
    var c = classifyBarcode(text);
    if (!c) return;
    if (scanNoResultTimer) { clearTimeout(scanNoResultTimer); scanNoResultTimer = null; }
    if (navigator.vibrate) { try { navigator.vibrate(80); } catch (e) {} }
    addCandidates([c]);
    scanCount++;
    var div = document.createElement("div");
    div.textContent = "✓ " + c.value + (c.field ? " → " + FIELD_LABELS[c.field] : "") + (c.note ? "（" + c.note + "）" : "");
    $("scan-list").appendChild(div);
    // 扫标签模式：按字段自动填入表单。物料/日期/型号用最新扫到的值；
    // 托盘号只在空着时填（托盘固定后连续加行，托盘保留，不覆盖）。
    if (scanAutoFill && c.field && c.fill) {
      var input = document.querySelector('input[name="' + c.field + '"]');
      if (input) {
        if (c.field === "tray") { if (!input.value) input.value = c.fill; }
        else input.value = c.fill;
      }
      setScanStatus("已扫到 " + scanCount + " 个。" + labelFillStatus());
      maybeAutoStop();
    } else {
      setScanStatus("已扫到 " + scanCount + " 个，可继续扫多个，点「停止扫码」后在下方勾选填入。");
    }
  }
  function stopScanner() {
    stopLiveOcr();
    terminateSharedOcrWorker();
    scanDlGen++; // 作废还在下的那次，迟到完成不再把摄像头打开
    hideScanDownload();
    scanDlMax = 0;
    torchOn = false;
    updateTorchButton();
    var ocrEl = $("ocr-live");
    if (ocrEl) ocrEl.textContent = "";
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
    scanCaptureBusy = false;
    scanAutoFill = false;
    if (scanNoResultTimer) { clearTimeout(scanNoResultTimer); scanNoResultTimer = null; }
    $("scanner").hidden = true;
    if (candidates.length > 0) {
      $("cand-panel").hidden = false;
      $("cand-panel").scrollIntoView();
    }
  }
  document.querySelectorAll("[data-scan]").forEach(function (btn) {
    btn.addEventListener("click", function () { openScanner(btn.getAttribute("data-scan") || "扫码"); });
  });
  $("scan-stop").addEventListener("click", stopScanner);
  $("scan-capture").addEventListener("click", captureDecode);
  $("scan-torch").addEventListener("click", toggleTorch);
  $("btn-scan-label").addEventListener("click", openLabelScanner);
  $("scan-dl-retry").addEventListener("click", function () { openLabelScanner(); });
  $("scan-dl-skip").addEventListener("click", function () {
    scanDlGen++; // 作废还在下的那次，迟到完成不再重复开摄像头
    hideScanDownload();
    openLabelScannerReady(false);
  });

  // ---------------- 拍照识别（Tesseract.js，eng+chi_sim，懒加载） ----------------
  var ocrBusy = false;
  function setOcrStatus(t) { $("ocr-status").textContent = t; }
  function ocrLogger(m) {
    var map = {
      "loading tesseract core": "正在加载识别核心…",
      "initializing tesseract": "正在初始化…",
      "loading language traineddata": "正在下载语言数据（首次约 30MB，之后浏览器缓存）…",
      "initializing api": "正在初始化识别…",
      "recognizing text": "正在识别文字…",
    };
    var base = map[m.status] || m.status;
    if (m.progress != null && (m.status === "recognizing text" || m.status === "loading language traineddata")) {
      base += " " + Math.round(m.progress * 100) + "%";
    }
    setOcrStatus(base);
  }
  function runOcr(file) {
    if (ocrBusy || !file) return;
    ocrBusy = true;
    var preview = $("ocr-preview");
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
    $("ocr-raw").hidden = true;
    setOcrStatus("正在加载识别库…");
    getSharedOcrWorker(ocrLogger).then(function (worker) {
      return worker.recognize(file);
    }).then(function (res) {
      var text = res.data.text;
      $("ocr-text").textContent = text;
      $("ocr-raw").hidden = false;
      var cands = extractOcrCandidates(text);
      if (!cands.length) {
        setOcrStatus("没识别出可用内容：请换个角度重拍（光线足、标签拍正、不要反光），或手动输入。");
      } else {
        addCandidates(cands);
        setOcrStatus("识别出 " + cands.length + " 个候选，已列在下方，勾选后点「填入已选」。数量不会自动填，仍需手动输入。");
      }
      ocrBusy = false;
    }).catch(function (e) {
      setOcrStatus("识别失败：" + ((e && e.message) || e) + "。可手动输入。");
      ocrBusy = false;
    });
  }
  $("btn-photo").addEventListener("click", function () { $("file-photo").click(); });
  $("btn-gallery").addEventListener("click", function () { $("file-gallery").click(); });
  $("file-photo").addEventListener("change", function () {
    if (this.files && this.files[0]) runOcr(this.files[0]);
    this.value = "";
  });
  $("file-gallery").addEventListener("change", function () {
    if (this.files && this.files[0]) runOcr(this.files[0]);
    this.value = "";
  });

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
    fetch("/api/count/list").then(function (r) {
      if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
      return r.json();
    }).then(function (j) {
      if (!j) return;
      var body = $("recent-body");
      var empty = $("recent-empty");
      if (!j.ok) { if (empty) { empty.textContent = "加载失败：" + (j.error || "未知错误"); empty.hidden = false; } return; }
      var rows = j.counts || [];
      if (empty) empty.hidden = rows.length > 0;
      if (!body) return;
      body.innerHTML = "";
      rows.forEach(function (r) {
        var tr = document.createElement("tr");
        tr.innerHTML = "<td>" + escHtml(r.material) + "</td><td>" + escHtml(r.tray) + "</td><td>" + escHtml(r.model || "") + "</td><td>" + escHtml(fmtDate8(r.date)) + "</td><td class=\"num\">" + escHtml(r.quantity) + "</td><td>" + escHtml(fmtTimeMs(r.created)) + "</td>";
        var td = document.createElement("td");
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "del";
        btn.textContent = "删除";
        btn.addEventListener("click", function () {
          if (!confirm("确定删除这一行吗？删除后 App 下次同步也会同步删除。")) return;
          fetch("/api/count/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tray: r.tray, material: r.material, date: r.date }) })
            .then(function (rr) { return rr.json(); })
            .then(function (jj) {
              if (jj.ok) { showBanner("🗑 已删除：" + escHtml(r.material) + " · " + escHtml(fmtDate8(r.date)) + "（托盘 " + escHtml(r.tray) + "）"); loadRecent(); }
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
  var countForm = $("count-form");
  if (countForm) {
    countForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var fd = new FormData(countForm);
      var payload = {
        tray: fd.get("tray"), material: fd.get("material"), model: fd.get("model"),
        date: fd.get("date"), quantity: fd.get("quantity"),
      };
      fetch("/api/count/submit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
        .then(function (r) {
          if (r.status === 401) { location.href = "/login.html?next=" + encodeURIComponent(location.pathname); return null; }
          return r.json();
        })
        .then(function (j) {
          if (!j) return;
          if (!j.ok) { showBanner("保存失败：" + escHtml(j.error || "未知错误"), true); return; }
          var row = j.row;
          showBanner("✅ 已记数：" + escHtml(row.material) + (row.model ? " · " + escHtml(row.model) : "") + " · " + escHtml(fmtDate8(row.date)) + " ×" + escHtml(row.quantity) + "（托盘 " + escHtml(row.tray) + "）");
          var q = countForm.querySelector('input[name="quantity"]');
          if (q) q.value = "";
          loadRecent();
        })
        .catch(function (e2) { showBanner("保存失败：" + escHtml(e2 && e2.message), true); });
    });
  }
  loadRecent();
})();
