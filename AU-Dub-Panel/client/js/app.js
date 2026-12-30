(function () {
  /* ==================================================================
     Odium Audition Plugin - panel
     İki rol, her biri üç adım; aynı anda tek adım açıktır, tamamlananlar başlığa iner:
       Seslendiren: orijinalleri diz -> kaydı eşle -> mixçiye paket gönder
       Mixçi:       paketi aç -> mixdown al + böl -> orijinal adlarla teslim et
     Tüm Audition işlemleri, panelin takip ettiği session'ı hedefler
     (kullanıcı bir WAV'a çift tıklasa bile yanlış belgeye yazılmaz).
     Hesap ekranları gate.js'te, yardım metinleri help.js'te.
     ================================================================== */

  var PS = window.ProjectStore;
  var AU = window.AuditionBridge;
  var Auth = window.OdiumAuth;
  var UI = window.OdiumUI;
  var Help = window.OdiumHelp;
  var Gate = window.OdiumGate;
  var el = UI.el;

  var ORIGINAL_TRACK = "ORIGINAL_REF";
  var CURRENT_VERSION = PS.APP_VERSION;
  var PREFS_KEY = "odium.prefs.v2";
  var DEFAULT_PRESET = "game_wav_48k_24_mono";

  var STEPS = {
    voice: [
      { id: "voStep1", button: "voPlaceBtn", session: true },
      { id: "voStep2", button: "voAlignBtn", session: true, next: "Devam: kaydını al", needs: "Önce orijinalleri diz. Kayıtlar onlara göre eşlenir." },
      { id: "voStep3", button: "voPackageBtn", session: true, next: "Devam: mixçiye gönder", needs: "Önce kayıtlarını eşle. Mixçi hangi kaydın hangi repliğe ait olduğunu buradan bilir." }
    ],
    mixer: [
      { id: "mxStep1", button: "mxOpenBtn" },
      { id: "mxStep2", button: "mxMixdownBtn", session: true, next: "Devam: mixdown al ve böl", needs: "Önce seslendirenden gelen paketi aç." },
      { id: "mxStep3", button: "mxExportBtn", next: "Devam: teslim et", needs: "Önce mixdown'ı repliklere böl. Teslim edilecek parçalar orada hazırlanır." }
    ]
  };

  var state = {
    role: null,
    view: "",               // ekrandaki adım
    project: null,
    sessionPath: "",
    sessionInfo: null,
    sessionProblem: null,   // { code, message }: oturum okunamıyorsa neden
    busy: false,
    picking: false,
    recClips: [],
    lastPackage: null,
    lastExport: null,
    restoring: null,
    lockWhenIdle: false,
    update: null
  };
  var stepStates = {};      // adım -> locked | ready | running | done | error
  var results = {};         // adım -> showResult/showError içeriği

  function $(id) { return document.getElementById(id); }
  function each(list, fn) { Array.prototype.forEach.call(list, fn); }
  function stepsOf(role) { return STEPS[role] || []; }
  function stepDef(id) { return STEPS.voice.concat(STEPS.mixer).filter(function (s) { return s.id === id; })[0]; }
  function nextOf(id) {
    var list = STEPS.voice.some(function (s) { return s.id === id; }) ? STEPS.voice : STEPS.mixer;
    for (var i = 0; i < list.length - 1; i++) if (list[i].id === id) return list[i + 1];
    return null;
  }

  /* ------------------------------------------------------------------ */
  /*  Log, durum satırı, hata raporu                                      */
  /* ------------------------------------------------------------------ */

  var logLines = [];
  var logTimer = null;
  var logView = null;       // Gelişmiş araçlar açıkken <pre>

  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  function log(message) {
    String(message).split("\n").forEach(function (ln) { logLines.push(stamp() + "  " + ln); });
    if (logLines.length > 3000) logLines.splice(0, logLines.length - 3000);
    if (logView && !logTimer) logTimer = setTimeout(flushLog, 80);
  }

  function flushLog() {
    logTimer = null;
    if (!logView) return;
    logView.textContent = logLines.slice(-600).join("\n");
    logView.scrollTop = logView.scrollHeight;
  }

  function setStatus(kind, text) {
    $("status").setAttribute("data-kind", kind);
    $("statusText").textContent = text;
    log("[" + kind + "] " + text);
  }

  function errorReport() {
    var p = state.project;
    var head = [
      "Odium Audition Plugin v" + CURRENT_VERSION,
      "Rol: " + (state.role || "-") + " / adım: " + (state.view || "-"),
      "Session: " + (state.sessionPath || "-"),
      "Proje: " + (p ? (p.projectName + " / " + p.lines.length + " replik / kök " + p.projectRootPath) : "-"),
      "FFmpeg: " + (PS.resolveFfmpegPath({ extensionDir: extensionDir() }) || "BULUNAMADI"),
      "Panel: " + navigator.userAgent,
      "Zaman: " + new Date().toString(),
      "----------------------------------------"
    ];
    return head.concat(logLines.slice(-500)).join("\r\n");
  }

  function copyReport() {
    var ok = UI.copy(errorReport());
    setStatus(ok ? "ok" : "warn", ok ? "Hata raporu kopyalandı. Destek için yapıştırıp gönder." : "Kopyalanamadı. Yardım > Gelişmiş araçlar'daki kayıttan elle kopyala.");
    return ok;
  }

  window.addEventListener("error", function (e) {
    log("JS HATA: " + (e.message || e) + (e.filename ? " @ " + e.filename.split("/").pop() + ":" + e.lineno : ""));
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    log("JS HATA (promise): " + (r && r.stack ? r.stack : r));
  });
  // Node tarafında yakalanmayan hata (ör. kapanan bir ffmpeg borusu) paneli düşürmesin.
  try {
    var proc = (window.cep_node && window.cep_node.process) || window.process;
    if (proc && proc.on) proc.on("uncaughtException", function (e) { log("NODE HATA: " + (e && e.stack ? e.stack : e)); });
  } catch (eProc) {}

  /* ------------------------------------------------------------------ */
  /*  Küçük yardımcılar                                                  */
  /* ------------------------------------------------------------------ */

  function loadPrefs() {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") || {}; } catch (e) { return {}; }
  }
  function savePref(key, value) {
    try { var p = loadPrefs(); p[key] = value; localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch (e) {}
  }

  function normPath(p) { return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(); }
  function baseName(p) { return String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop(); }
  function dirName(p) { var s = String(p || "").replace(/\\/g, "/"); return s.slice(0, s.lastIndexOf("/")); }

  function nodeReq() { return (window.cep_node && window.cep_node.require) ? window.cep_node.require : window.require; }

  var extDirCache = null;
  function extensionDir() {
    if (extDirCache !== null) return extDirCache;
    var dir = "";
    try {
      var cs = new window.CSInterface();
      dir = cs.getSystemPath(window.SystemPath && window.SystemPath.EXTENSION ? window.SystemPath.EXTENSION : "extension") || "";
    } catch (e) {}
    if (!dir) {
      try {
        var href = decodeURI(String(window.location.href)).replace(/^file:\/\/\/?/, "");
        dir = href.replace(/\/client\/[^/]*$/, "");
      } catch (e2) {}
    }
    extDirCache = String(dir).replace(/\\/g, "/");
    return extDirCache;
  }

  function fmtSec(s) {
    if (typeof s !== "number" || !isFinite(s)) return "-";
    var m = Math.floor(s / 60);
    var r = s - m * 60;
    return (m < 10 ? "0" : "") + m + ":" + (r < 10 ? "0" : "") + r.toFixed(1);
  }
  function fmtShort(s) { return (Number(s) || 0).toFixed(1).replace(".", ",") + " sn"; }
  function fmtSize(bytes) {
    var mb = bytes / 1048576;
    if (mb >= 1024) return (mb / 1024).toFixed(mb >= 10240 ? 0 : 1) + " GB";
    return (mb >= 10 ? Math.round(mb) : mb.toFixed(1)) + " MB";
  }
  // Bu boyutun üstündeki paketler onay ister (test için tercih: bigPackageGB).
  var BIG_PACKAGE_BYTES = (Number(loadPrefs().bigPackageGB) || 20) * 1073741824;

  function userError(message, code) {
    var e = new Error(message);
    e.userFacing = true;
    if (code) e.code = code;
    return e;
  }

  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function selectedTake(line) { return PS.getSelectedTake(line); }
  function hasBounds(take) { return !!take && typeof take.mixStart === "number" && typeof take.mixEnd === "number" && take.mixEnd > take.mixStart; }

  // Repliğin durumu: "none" kaydı yok, "rec" kaydı eşli, "split" mixdown'dan kesildi.
  function lineInfo(line) {
    var t = selectedTake(line);
    var info = { name: line.originalName || line.lineId, original: Number(line.originalDuration) || 0, recording: 0, start: null, state: "none" };
    var bounds = PS.boundsTakeForLine(line);
    if (bounds) { info.start = bounds.mixStart; info.recording = bounds.mixEnd - bounds.mixStart; info.state = "rec"; }
    if (t && t.sourceKind === "mix_split") { info.state = "split"; info.recording = Number(t.duration) || info.recording; }
    return info;
  }

  function projectStats(project) {
    var s = { lines: 0, aligned: 0, split: 0 };
    if (!project || !project.lines) return s;
    s.lines = project.lines.length;
    project.lines.forEach(function (line) {
      var st = lineInfo(line).state;
      if (st !== "none") s.aligned++;
      if (st === "split") s.split++;
    });
    return s;
  }

  // Dosya/klasör penceresi: aynı anda tek pencere, gecikirse kullanıcı ne yapacağını bilsin.
  function pick(open) {
    if (state.picking) { setStatus("warn", "Seçme penceresi zaten açık. Görünmüyorsa Alt+Tab'a bas."); return Promise.resolve(null); }
    state.picking = true;
    setStatus("busy", "Seçme penceresi açılıyor. Görünmüyorsa Alt+Tab'a bas.");
    return open().then(function (p) { state.picking = false; return p; }, function (e) { state.picking = false; throw e; });
  }
  function pickFolderInto(input, prefKey, title, initial) {
    pick(function () { return PS.pickFolderDialog(title, initial); }).then(function (p) {
      if (p) { input.value = p; savePref(prefKey, p); }
      setStatus("idle", p ? "Klasör seçildi: " + baseName(p) : nextStepHint());
    }, function (e) { setStatus("error", e.message); });
  }

  /* ------------------------------------------------------------------ */
  /*  Adım kartları                                                       */
  /* ------------------------------------------------------------------ */

  function setStepState(id, s) { stepStates[id] = s; renderStep(id); }
  function stepState(id) { return stepStates[id] || "ready"; }

  // Adımın kartı: başlık, kilit, düğme ve üstteki uyarı.
  function renderStep(id) {
    var node = $(id), def = stepDef(id), st = stepState(id), r = results[id];
    var open = state.view === id, locked = st === "locked";
    var body = node.querySelector(".step-body"), head = node.querySelector(".step-head"), go = $(def.button);
    node.setAttribute("data-state", st);
    node.classList.toggle("open", open);
    head.setAttribute("aria-expanded", String(open));
    node.querySelector(".step-brief").textContent = locked ? "kapalı" : st === "error" ? "hata" : r && r.brief || "";
    body.hidden = !open;
    // Kapalı adımda yalnızca neyin eksik olduğu görünür. Sonuç ve uyarı kendi gizliliğini yönetir.
    each(body.children, function (c) {
      if (!c.classList.contains("result") && !c.classList.contains("notice")) c.hidden = locked;
    });
    if (!go.dataset.label) go.dataset.label = go.textContent;
    go.textContent = st === "error" && r && r.retry ? "Yeniden dene" : go.dataset.label;
    go.classList.toggle("quiet", st === "done" && !!r);
    renderNotice(id);
  }

  // Çözümü hemen altında adım adım yazan hatalarda uzun mesaj yerine kısa başlık.
  var SHORT_TITLES = { NO_SESSION: "Önce Audition'da bir session aç", UNSAVED: "Session'ı bir kez kaydet" };

  function resultTitle(text, role) { return el("p", { class: "result-title", role: role }, [el("span", { class: "dot" }), el("span", { text: text })]); }
  function stepList(steps) { return el("ol", { class: "guide" }, steps.map(function (s) { return el("li", { text: s }); })); }

  // Adım yapılamıyorsa nedeni ve çıkış yolu, düğmeye basılmadan görünür.
  function renderNotice(id) {
    var def = stepDef(id), box = UI.clear($(id).querySelector(".notice"));
    var locked = stepState(id) === "locked", problem = state.sessionProblem;
    box.hidden = true;
    if (locked) {
      var list = stepsOf(state.role), first = list.filter(function (s) { return stepState(s.id) !== "locked" && stepState(s.id) !== "done"; })[0] || list[0];
      box.appendChild(resultTitle("Bu adım henüz kapalı"));
      box.appendChild(el("p", { class: "result-sub", text: def.needs }));
      box.appendChild(el("div", { class: "acts" }, [el("button", { class: "btn", type: "button", text: "Sıradaki adıma git", onclick: function () { showStep(first.id, true); } })]));
      box.hidden = false;
    } else if (def.session && problem && stepState(id) !== "running" && !(results[id] && results[id].kind === "error")) {
      var topic = Help.forError(problem);
      box.appendChild(resultTitle(SHORT_TITLES[problem.code] || problem.message));
      if (topic) box.appendChild(stepList(topic.steps));
      box.hidden = false;
    }
  }

  // fraction: 0..1 ya da null (süre belirsiz)
  function setProgress(id, fraction) {
    var bar = $(id).querySelector(".progress"), known = typeof fraction === "number";
    bar.classList.toggle("indet", !known);
    bar.firstElementChild.style.transform = known ? "scaleX(" + Math.max(0.02, Math.min(1, fraction)) + ")" : "";
  }
  // Süren işlemin ayrıntısı; sık değiştiği için log'a yazılmaz.
  function detail(text) { $("statusText").textContent = text; }

  // kind: ok | warn | error. brief: adım kapalıyken başlıkta görünen kısa özet. next: sonraki adım düğmesi çıksın.
  function showResult(id, kind, title, opts) {
    opts = opts || {};
    var next = opts.next ? nextOf(id) : null;
    results[id] = { kind: kind, brief: opts.brief === undefined ? "" : String(opts.brief) };
    var box = UI.clear($(id).querySelector(".result"));
    box.setAttribute("data-kind", kind);
    box.appendChild(resultTitle(title));
    if (opts.sub) box.appendChild(el("p", { class: "result-sub", text: opts.sub }));
    if (opts.list && opts.list.length) {
      var max = opts.listMax || 8;
      var items = opts.list.slice(0, max).map(function (t) { return el("li", { text: t }); });
      if (opts.list.length > max) items.push(el("li", { text: "… ve " + (opts.list.length - max) + " tane daha" }));
      box.appendChild(el("ul", { class: "result-list" }, items));
    }
    var acts = (opts.actions || []).map(function (a) { return el("button", { class: "btn", type: "button", text: a.label, onclick: a.run }); });
    if (next) acts.unshift(el("button", { class: "btn btn-primary", type: "button", text: next.next, onclick: function () { showStep(next.id, true); } }));
    if (acts.length) box.appendChild(el("div", { class: "acts" }, acts));
    box.hidden = false;
    renderStep(id);
  }

  // Hata: ne oldu, şimdi ne yapılacak, elindeki düğmeler.
  function showError(id, e) {
    var topic = Help.forError(e);
    var message = e && e.message ? e.message : String(e);
    results[id] = { kind: "error", retry: true };
    var box = UI.clear($(id).querySelector(".result"));
    box.setAttribute("data-kind", "error");
    box.appendChild(resultTitle(SHORT_TITLES[e && e.code] || message, "alert"));
    if (e && e.hint) box.appendChild(el("p", { class: "result-sub", text: e.hint }));
    if (topic) {
      box.appendChild(el("p", { class: "what-now", text: "Şimdi ne yap" }));
      box.appendChild(stepList(topic.steps));
    }
    var acts = (topic && topic.act || []).filter(function (a) { return a !== "report"; }).concat("report");
    box.appendChild(el("div", { class: "acts" }, helpButtons(acts)));
    box.hidden = false;
    renderStep(id);
  }

  function clearResult(id) {
    delete results[id];
    var box = $(id).querySelector(".result");
    box.hidden = true;
    UI.clear(box);
    renderStep(id);
  }

  // Kayıt anlatımı ilk kayda kadar açık durur; sonuç gelince yer açar.
  function foldHowTo() { $("voHowTo").open = !results.voStep2 && !projectStats(state.project).aligned; }

  // Bir adımı açar, ötekiler başlığa iner.
  function showStep(id, byUser) {
    state.view = id;
    stepsOf(state.role).forEach(function (s) { renderStep(s.id); });
    foldHowTo();
    if (!byUser) return;
    $(id).querySelector(".step-head").focus({ preventScroll: true });
    $(id).scrollIntoView({ block: "nearest" });
  }
  each(document.querySelectorAll(".step"), function (node) {
    node.querySelector(".step-head").addEventListener("click", function () { showStep(node.id, true); });
  });

  // Kullanıcının kaldığı adım.
  function currentStep() {
    var s = projectStats(state.project);
    if (state.role === "voice") return !state.project ? "voStep1" : s.aligned < s.lines ? "voStep2" : "voStep3";
    return !state.project ? "mxStep1" : !s.split ? "mxStep2" : "mxStep3";
  }

  function setBusyUi(busy) {
    each(document.querySelectorAll("#work button, #work input, #work select"), function (b) {
      // Adım başlıkları ve yardım, işlem sürerken de açılabilir.
      if (!b.closest(".tips") && !b.classList.contains("step-head")) b.disabled = busy;
    });
  }

  // Bir adımı çalıştırır: meşgul durumu, hata yakalama, kullanıcıya anlaşılır mesaj.
  // fn "cancel" dönerse (ör. dosya seçilmedi) adım eski haline döner.
  async function runStep(id, busyText, fn) {
    if (state.busy) { setStatus("warn", "Süren işlem bitmeden yenisi başlatılamaz."); return; }
    state.busy = true;
    var prev = stepState(id);
    setStepState(id, "running");
    setProgress(id, null);
    setBusyUi(true);
    setStatus("busy", busyText);
    try {
      if (state.polling) await state.polling;
      if (state.restoring) await state.restoring;
      var outcome = await fn();
      // "cancel": kullanıcı vazgeçti; "hold": sonuç kutusunda onay bekleniyor.
      if (outcome === "cancel" || outcome === "hold") {
        setStepState(id, prev === "running" || prev === "error" ? "ready" : prev);
        if (outcome === "cancel") setStatus("idle", "Vazgeçildi.");
      } else if (stepState(id) === "running") {
        setStepState(id, "done");
      }
    } catch (e) {
      setStepState(id, "error");
      showError(id, e);
      var msg = e && e.message ? e.message : String(e);
      setStatus("error", "Tamamlanamadı. Çözümü aşağıda yazıyor.");
      log("HATA " + (e && e.code ? "[" + e.code + "] " : "") + msg);
      if (e && e.stack && !e.userFacing) log(e.stack);
    } finally {
      state.busy = false;
      setBusyUi(false);
      refreshGates();
      refreshLines();
      foldHowTo();
      if (state.view === id) $(id).querySelector(".result").scrollIntoView({ block: "nearest" });
      if (state.lockWhenIdle) lock();
    }
  }

  function gate(id, available, done) {
    var cur = stepState(id);
    if (cur === "running") return;
    if (!available) { setStepState(id, "locked"); return; }
    if (done) { if (cur !== "error") setStepState(id, "done"); return; }
    if (cur === "locked" || cur === "done") setStepState(id, "ready");
  }

  function refreshGates() {
    var s = projectStats(state.project);
    if (state.role === "voice") {
      gate("voStep1", true, !!state.project);
      gate("voStep2", !!state.project, s.aligned > 0);
      gate("voStep3", s.aligned > 0, !!state.lastPackage);
    } else if (state.role === "mixer") {
      gate("mxStep1", true, !!state.project);
      gate("mxStep2", !!state.project, s.split > 0);
      gate("mxStep3", s.split > 0, !!state.lastExport);
    }
  }

  /* ------------------------------------------------------------------ */
  /*  Replik listesi                                                      */
  /* ------------------------------------------------------------------ */

  var infos = [];           // state.project.lines ile aynı sırada
  var linesSheet = null;

  function refreshLines() {
    infos = state.project && state.project.lines ? state.project.lines.map(lineInfo) : [];
    var none = infos.filter(function (i) { return i.state === "none"; }).length;
    $("linesBtn").hidden = !infos.length;
    $("linesInfo").textContent = infos.length + (none === infos.length ? " · henüz kayıt yok" : none ? " · " + none + " kaydı yok" : "");
    if (linesSheet) linesSheet.refresh();
  }

  function lineMeta(info) {
    if (info.state === "none") return "kaydı yok";
    if (info.state === "split") return "bölündü · " + fmtShort(info.recording);
    return fmtSec(info.start) + " · " + fmtShort(info.recording);
  }

  function openLines() {
    if (!infos.length || linesSheet) return;
    var onlyMissing = false, shown = [], editable = state.role === "voice";
    var seg = el("div", { class: "seg" });
    var empty = el("p", { class: "sheet-note", text: "Bütün repliklerin kaydı var." });
    var list = UI.virtualList(44, function (row) {
      var i = shown[row], info = infos[i];
      return el(editable ? "button" : "div", { class: "vrow", type: editable ? "button" : null, "data-state": info.state, title: info.name, onclick: editable ? function () { openPicker(i); } : null }, [
        el("span", { class: "dot" }), el("span", { class: "vrow-name", text: info.name }), el("span", { class: "vrow-meta", text: lineMeta(info) })
      ]);
    });
    function refresh() {
      if (!infos.length) { linesSheet.sheet.close(); return; }
      var missing = infos.filter(function (n) { return n.state === "none"; }).length;
      shown = [];
      infos.forEach(function (n, i) { if (!onlyMissing || n.state === "none") shown.push(i); });
      UI.clear(seg);
      [["Hepsi " + infos.length, false], ["Kaydı yok " + missing, true]].forEach(function (o) {
        seg.appendChild(el("button", { type: "button", text: o[0], "aria-pressed": String(onlyMissing === o[1]), onclick: function () { onlyMissing = o[1]; refresh(); list.node.scrollTop = 0; } }));
      });
      empty.hidden = shown.length > 0;
      list.set(shown.length);
    }
    var sheet = UI.sheet({ title: "Replikler", full: true, body: [
      editable ? el("p", { class: "sheet-note", text: "Kaydını değiştirmek için repliğe tıkla." }) : null, seg, empty, list.node
    ], onClose: function () { linesSheet = null; } });
    sheet.body.classList.add("list");
    linesSheet = { sheet: sheet, refresh: refresh };
    refresh();
  }
  $("linesBtn").addEventListener("click", openLines);

  /* ------------------------------------------------------------------ */
  /*  Elle eşleme (seslendiren)                                           */
  /* ------------------------------------------------------------------ */

  function clipLabel(c, i) { return "#" + (i + 1) + "  " + fmtSec(c.startSeconds) + " · " + c.durationSeconds.toFixed(1) + " sn"; }

  // Panel yeniden açıldıysa kayıt clip'leri bellekte yoktur; session'dan okunur.
  async function loadRecClips() {
    if (state.recClips.length) return state.recClips;
    var recs = await AU.readTakeClips({ sessionPath: state.sessionPath, auto: true });
    if (!recs.ok) throw userError(recs.message, recs.code);
    if (recs.extra.trackName === ORIGINAL_TRACK) return [];
    state.recClips = (recs.extra.clips || []).slice().sort(function (a, b) { return a.startSeconds - b.startSeconds; });
    return state.recClips;
  }

  function openPicker(index) {
    var line = state.project && state.project.lines[index];
    if (!line) return;
    if (state.busy) { setStatus("warn", "İşlem sürerken eşleme değiştirilemez."); return; }
    loadRecClips().then(function (clips) {
      if (!clips.length) { setStatus("warn", "2. track'te kayıt yok. Önce kaydını al."); openHelp("kayit-nasil"); return; }
      showPicker(line, index, clips);
    }, function (e) { setStatus("error", e.message); });
  }

  function showPicker(line, index, clips) {
    var take = selectedTake(line), at = typeof line.timelineStart === "number" ? line.timelineStart : 0;
    var owner = {};
    infos.forEach(function (n, i) { if (n.start !== null && i !== index) owner[n.start.toFixed(2)] = n.name; });
    // Orijinale en yakın kayıt en üstte.
    var order = clips.map(function (c, i) { return i; }).sort(function (a, b) { return Math.abs(clips[a].startSeconds - at) - Math.abs(clips[b].startSeconds - at); });
    var list = UI.virtualList(44, function (row) {
      var i = row === 0 ? -1 : order[row - 1], c = clips[i];
      var current = c ? hasBounds(take) && Math.abs(c.startSeconds - take.mixStart) < 0.002 : !hasBounds(take);
      var used = c && owner[c.startSeconds.toFixed(2)];
      return el("button", { class: "vrow", type: "button", "data-state": c ? "rec" : "none", "aria-pressed": String(current), onclick: function () { sheet.close(); assignClip(line, i, clips); } }, [
        el("span", { class: "dot" }),
        el("span", { class: "vrow-name", text: c ? "Kayıt " + (i + 1) + (used ? "  (" + used + ")" : "") : "Bu repliğin kaydı yok" }),
        c ? el("span", { class: "vrow-meta", text: fmtSec(c.startSeconds) + " · " + fmtShort(c.durationSeconds) }) : null
      ]);
    });
    var sheet = UI.sheet({ title: "Kaydını seç", full: true, body: [
      el("p", { class: "sheet-note", text: (line.originalName || line.lineId) + " · orijinali " + fmtSec(at) + " konumunda, " + fmtShort(line.originalDuration) + ". En yakın kayıt en üstte." }), list.node
    ] });
    sheet.body.classList.add("list");
    list.set(clips.length + 1);
  }

  function assignClip(line, clipIndex, clips) {
    if (state.busy) return;
    var p = state.project;
    try {
      if (clipIndex < 0) {
        line.takes = (line.takes || []).filter(function (tk) { return tk.sourceKind !== "live_recording"; });
        line.selectedTakeId = null;
        PS.saveProject(p);
      } else {
        PS.setLiveTakeForLine(p, line.lineId, clips[clipIndex]);
      }
      var s = projectStats(p), full = s.aligned === s.lines;
      showResult("voStep2", full ? "ok" : "warn", s.aligned + "/" + s.lines + " replik eşlendi", { brief: s.aligned + "/" + s.lines, sub: "Elle düzeltildi.", next: s.aligned > 0, actions: [LINES_ACTION] });
      setStatus("ok", "Eşleme kaydedildi.");
      log("Elle eşleme: " + (line.originalName || line.lineId) + " <- " + (clipIndex < 0 ? "yok" : clipLabel(clips[clipIndex], clipIndex)));
      refreshGates();
      refreshLines();
    } catch (e) { setStatus("error", "Eşleme değiştirilemedi: " + e.message); }
  }

  var LINES_ACTION = { label: "Listeden elle düzelt", run: openLines };

  /* ------------------------------------------------------------------ */
  /*  Session takibi                                                      */
  /* ------------------------------------------------------------------ */

  function renderSession() {
    var info = state.sessionInfo, problem = state.sessionProblem;
    var bar = $("sessionBar"), name = $("sessionName");
    // Mixçinin ilk adımında session açık olmak zorunda değil; uyarı rengi gösterilmez.
    var quiet = problem && problem.code === "NO_SESSION" && state.role === "mixer";
    bar.setAttribute("data-state", problem && !quiet ? "missing" : info ? "ok" : "unknown");
    name.textContent = info ? info.name + (info.dirty ? " •" : "") : !problem ? "Kontrol ediliyor" : problem.code === "HOST_BUSY" ? "Audition yanıt vermiyor" : problem.code === "NO_SESSION" ? "Açık session yok" : "Session okunamadı";
    name.title = info && info.path || "";
    if (state.view) renderNotice(state.view);
  }

  // Panelin çalıştığı session'ı okur: kullanıcı Audition'da başka bir session'a geçtiyse
  // (ya da takip edilen kapandıysa) ona geçer ve o session'ın projesini (varsa) yükler.
  // Aktif belge WAV ise (clip'e çift tıklanmış) takip edilen session'da kalınır.
  async function refreshSession() {
    var r = await AU.getSessionInfo(state.sessionPath, true);
    lastPoll = Date.now();
    if (!r.ok) {
      state.sessionInfo = null;
      state.sessionProblem = { code: r.code, message: r.message };
      renderSession();
      return null;
    }
    var info = r.extra || {};
    var changed = normPath(info.path) !== normPath(state.sessionPath);
    state.sessionInfo = info;
    state.sessionPath = info.path || "";
    state.sessionProblem = info.path ? null : { code: "UNSAVED", message: "Session henüz kaydedilmemiş." };
    renderSession();
    if (changed) onSessionChanged(info);
    return info;
  }

  async function requireSession() {
    var info = await refreshSession();
    if (!info) throw userError(state.sessionProblem.message || "Audition'da açık bir multitrack session yok.", state.sessionProblem.code);
    if (!info.path) throw userError("Session henüz diske kaydedilmemiş.", "UNSAVED");
    return info;
  }

  function resetStepResults() {
    stepsOf("voice").concat(stepsOf("mixer")).forEach(function (s) {
      clearResult(s.id);
      if (stepState(s.id) === "error") setStepState(s.id, "ready");
    });
    state.recClips = [];
    state.lastPackage = null;
    state.lastExport = null;
  }

  // Proje dosyası yok (session başka yere kaydedilmiş, v1.x projesi, silinmiş .odium) ama
  // session'da dizili orijinaller var: projeyi onlardan kur. Orijinalleri silip yeniden
  // dizmek gerekmez; kaldığı yerden devam edilir.
  async function rebuildVoiceProject(info) {
    var t = (info.tracks || []).filter(function (tr) { return tr.name === ORIGINAL_TRACK; })[0];
    if (!t || !t.clipCount) return null;
    var r = await AU.readTakeClips({ sessionPath: info.path, trackName: ORIGINAL_TRACK });
    if (!r.ok || !r.extra || r.extra.trackName !== ORIGINAL_TRACK || !(r.extra.clips || []).length) return null;
    var project = PS.buildProjectFromOriginalTrack(r.extra.clips, {
      rootDir: dirName(info.path),
      projectName: baseName(info.path).replace(/\.sesx$/i, ""),
      exportPresetId: loadPrefs().mxPreset || DEFAULT_PRESET
    });
    PS.saveProject(project);
    log("Proje session'daki " + project.lines.length + " orijinalden yeniden kuruldu: " + info.path);
    return project;
  }

  function showVoiceRebuilt(project) {
    showResult("voStep1", "ok", "Session'daki " + project.lines.length + " orijinalden proje kuruldu", { brief: project.lines.length, sub: "Yeniden dizmeye gerek yok. Kaldığın yerden devam et.", next: true });
  }

  function onSessionChanged(info) {
    resetStepResults();
    state.project = null;
    var corrupt = null;
    var projectPath = info.path ? PS.findSessionProject(info.path) : "";
    if (projectPath) {
      try {
        state.project = PS.loadProjectFromPath(projectPath);
        log("Session projesi yüklendi: " + projectPath + (state.project.recoveredFromBackup ? " (yedekten)" : ""));
      } catch (e) {
        corrupt = e;
        log("Session projesi okunamadı: " + e.message);
      }
    }
    var s = projectStats(state.project);
    if (state.role === "voice" && state.project) {
      showResult("voStep1", "ok", s.lines + " orijinal dizili", { brief: s.lines, next: true });
      if (s.aligned) showResult("voStep2", s.aligned < s.lines ? "warn" : "ok", s.aligned + "/" + s.lines + " replik eşlenmiş", { brief: s.aligned + "/" + s.lines, sub: "Yeni kayıt aldıysan yeniden eşle.", next: true, actions: s.aligned < s.lines ? [LINES_ACTION] : [] });
    }
    if (state.role === "voice" && !state.project) {
      state.restoring = rebuildVoiceProject(info).then(function (project) {
        if (project && !state.project && normPath(state.sessionPath) === normPath(info.path)) {
          state.project = project;
          showVoiceRebuilt(project);
          refreshGates();
          refreshLines();
          if (!state.busy) { showStep(currentStep()); setStatus("ok", nextStepHint()); }
        }
      }, function (e) { log("Session'dan proje kurulamadı: " + (e && e.message ? e.message : e)); }).then(function () { state.restoring = null; });
    }
    if (state.role === "mixer" && state.project) {
      showResult("mxStep1", "ok", "Açık session'ın projesi yüklendi · " + s.lines + " replik", { brief: s.lines, sub: state.project.projectRootPath, next: true });
      if (s.split) showResult("mxStep2", "ok", s.split + " parça bölünmüş", { brief: s.split, sub: "Mixi değiştirdiysen yeniden mixdown al.", next: true });
    }
    if (state.role === "mixer" && corrupt) showError("mxStep1", corrupt);
    refreshGates();
    refreshLines();
    if (!state.busy) {
      showStep(currentStep());
      setStatus("idle", nextStepHint());
    }
  }

  // Audition'da session açılınca/değişince panel kendisi algılar. Panel kullanılmıyorken
  // (ör. kayıt sürerken) Audition'a daha seyrek sorulur.
  var lastPoll = 0, lastUse = Date.now();
  function canPoll() {
    return state.role && !state.busy && !state.polling && !document.hidden && !Gate.isOpen() && !AU.isWaiting();
  }
  function poll() {
    if (!canPoll()) return;
    lastPoll = Date.now();
    state.polling = refreshSession().then(null, function (e) { log("Session okunamadı: " + e.message); }).then(function () { state.polling = null; });
  }
  setInterval(function () {
    var relaxed = state.sessionInfo && Date.now() - lastUse > 60000;
    if (Date.now() - lastPoll >= (relaxed ? 11500 : 3500)) poll();
  }, 4000);
  function used() {
    var away = Date.now() - lastUse > 4000;
    lastUse = Date.now();
    if (away && Date.now() - lastPoll > 1500) poll();
  }
  ["mousemove", "mousedown", "keydown"].forEach(function (n) { document.addEventListener(n, used, true); });
  window.addEventListener("focus", used);

  function rereadSession() {
    if (state.busy || !state.role) return;
    refreshSession().then(function (info) {
      if (info && info.path) { setStatus("idle", "Session: " + info.name); return; }
      var topic = Help.forError(state.sessionProblem);
      setStatus("warn", state.sessionProblem.message);
      if (topic) openHelp(topic.id);
    });
  }
  $("sessionRefreshBtn").addEventListener("click", rereadSession);

  /* ------------------------------------------------------------------ */
  /*  Rol                                                                 */
  /* ------------------------------------------------------------------ */

  function enterRole(role) {
    state.role = role;
    state.sessionPath = "";
    state.sessionInfo = null;
    state.sessionProblem = null;
    state.project = null;
    document.body.setAttribute("data-role", role);
    $("home").hidden = true;
    $("work").hidden = false;
    $("voiceSteps").hidden = role !== "voice";
    $("mixerSteps").hidden = role !== "mixer";
    $("roleLabel").textContent = role === "voice" ? "Seslendiren" : "Mixçi";
    resetStepResults();
    refreshGates();
    refreshLines();
    showStep(currentStep());
    renderSession();
    savePref("role", role);
    setStatus("busy", "Session okunuyor.");
    // İlk okuma da "polling" sayılır: hemen basılan düğme onun bitmesini bekler.
    state.polling = refreshSession().then(function (info) {
      if (!info && state.sessionProblem.code === "NO_SESSION" && role === "mixer") setStatus("idle", nextStepHint());
      else if (!info) setStatus("warn", state.sessionProblem.code === "NO_SESSION" ? "Session açınca panel kendisi görür." : state.sessionProblem.message);
      else if (!info.path) setStatus("warn", state.sessionProblem.message);
    }, function (e) { setStatus("error", e.message); }).then(function () { state.polling = null; });
  }

  // Kullanıcının kaldığı yere göre bir sonraki işi söyler.
  function nextStepHint() {
    var s = projectStats(state.project);
    if (state.role === "voice") {
      if (!state.project) return "Hazır. Orijinalleri dizerek başla.";
      if (!s.aligned) return "Kaydını al, sonra eşle.";
      return s.aligned < s.lines ? (s.lines - s.aligned) + " repliğin kaydı eksik." : "Hepsi eşli. Paketi hazırlayabilirsin.";
    }
    if (state.role !== "mixer") return "Hazır";
    if (!state.project) return "Hazır. Zip'i seçerek başla.";
    return !s.split ? "Mixini bitir, sonra böl." : "Parçalar hazır. Teslim edebilirsin.";
  }

  function showHome() {
    if (state.busy) return;
    state.role = null;
    state.view = "";
    state.project = null;
    state.sessionPath = "";
    $("work").hidden = true;
    $("home").hidden = false;
    savePref("role", "");
    setStatus("idle", "Hazır");
  }
  $("homeBtn").addEventListener("click", showHome);

  each(document.querySelectorAll(".role"), function (b) {
    b.addEventListener("click", function () { enterRole(b.getAttribute("data-role")); });
  });

  /* ================================================================== */
  /*  SESLENDİREN                                                         */
  /* ================================================================== */

  $("voFolderBtn").addEventListener("click", function () {
    pickFolderInto($("voFolderInput"), "voFolder", "Orijinal ses klasörünü seç", $("voFolderInput").value.trim());
  });

  // ADIM 1: orijinalleri ORIGINAL_REF track'ine diz
  $("voPlaceBtn").addEventListener("click", function () {
    runStep("voStep1", "Hazırlanıyor", async function () {
      var info = await requireSession();
      var folder = $("voFolderInput").value.trim();
      if (!folder) {
        detail("Klasör seçiliyor");
        folder = await pick(function () { return PS.pickFolderDialog("Orijinal ses klasörünü seç", ""); });
        if (!folder) return "cancel";
        $("voFolderInput").value = folder;
      }
      savePref("voFolder", folder);
      var gap = Math.max(1, Math.min(60, Number($("voGapInput").value) || 6));
      $("voGapInput").value = gap;
      savePref("voGap", gap);

      var origTrack = (info.tracks || []).filter(function (t) { return t.name === ORIGINAL_TRACK; })[0];
      if (origTrack && origTrack.clipCount > 0) {
        var existing = PS.findSessionProject(info.path);
        if (existing) {
          state.project = PS.loadProjectFromPath(existing);
          showResult("voStep1", "ok", "Orijinaller bu session'da zaten dizili · " + state.project.lines.length + " replik", { brief: state.project.lines.length, sub: "Proje yüklendi, yeniden dizmeye gerek yok.", next: true });
          setStatus("ok", "Proje yüklendi.");
          return;
        }
        var rebuilt = await rebuildVoiceProject(info);
        if (rebuilt) {
          state.project = rebuilt;
          showVoiceRebuilt(rebuilt);
          setStatus("ok", "Proje session'daki orijinallerden kuruldu.");
          return;
        }
        throw userError("Session'ın ORIGINAL_REF track'inde zaten " + origTrack.clipCount + " clip var ama okunamadı.", "TRACK_NOT_EMPTY");
      }

      var sessionDir = dirName(info.path);
      var sessionName = baseName(info.path).replace(/\.sesx$/i, "");
      detail("Sesler okunuyor");
      var project = await PS.buildProjectFromFolder(folder, {
        projectRootPath: sessionDir,
        projectName: sessionName,
        gapSeconds: gap,
        exportPresetId: loadPrefs().mxPreset || DEFAULT_PRESET,
        extensionDir: extensionDir()
      }, function (msg, done, total) {
        if (total) { setProgress("voStep1", 0.4 * done / total); detail("Süreler okunuyor " + done + "/" + total); }
      });
      var unreadable = project.lines.filter(function (l) { return typeof l.originalDuration !== "number"; }).map(function (l) { return l.originalName; });
      if (unreadable.length) {
        var e = userError(unreadable.length + " dosyanın süresi okunamadı. Bozuk ya da desteklenmeyen biçimde.", "UNREADABLE");
        e.hint = unreadable.slice(0, 6).join(", ") + (unreadable.length > 6 ? " …" : "");
        throw e;
      }

      var payload = PS.buildPlacementPayload(project, { sourceMode: "original_only" });
      payload.sessionPath = info.path;
      payload.refuseIfTrackHasClips = ORIGINAL_TRACK;
      if (!payload.placeableClips) throw userError("Klasördeki seslere erişilemedi.", "NO_AUDIO");
      detail("Audition'a diziliyor 0/" + payload.placeableClips);
      var r = await AU.placeClips(payload, function (done, total) {
        setProgress("voStep1", 0.4 + 0.6 * done / total);
        detail("Audition'a diziliyor " + done + "/" + total);
      });
      var extra = r.extra || {};
      var placed = extra.placed || 0;
      if (!r.ok && !placed) throw userError(r.message.split("\n")[0], r.code);

      PS.saveProject(project);
      state.project = project;
      await refreshSession();
      if (r.ok) {
        showResult("voStep1", "ok", placed + " orijinal dizildi", { brief: placed, sub: gap + " sn aralıkla. Şimdi her orijinalin altına, 2. track'e kaydını al.", next: true });
        setStatus("ok", "Orijinaller dizildi. Şimdi kaydını al.");
      } else {
        // Audition yanıt vermeyi kestiyse failures boştur; nedeni mesajdadır.
        var failures = extra.failures && extra.failures.length ? extra.failures : [r.message];
        showResult("voStep1", "warn", placed + " orijinal dizildi, " + Math.max(0, payload.placeableClips - placed) + " dosya dizilemedi", { brief: placed + "/" + payload.placeableClips, list: failures, next: true, actions: [{ label: "Ne yapmalıyım?", run: function () { openHelp("dizilemedi"); } }] });
        setStatus("warn", "Bazı orijinaller dizilemedi.");
      }
    });
  });

  // ADIM 2: 2. track'teki kayıtları orijinallere eşle
  $("voAlignBtn").addEventListener("click", function () {
    runStep("voStep2", "Kayıtlar okunuyor", async function () {
      var info = await requireSession();
      if (!state.project) throw userError("Önce orijinalleri diz.");
      var recs = await AU.readTakeClips({ sessionPath: info.path, auto: true });
      if (!recs.ok) throw userError(recs.code === "NO_TRACK" ? "Kayıt track'i yok. Kaydını orijinallerin altına, 2. track'e al." : recs.message, recs.code);
      var clips = (recs.extra.clips || []).slice().sort(function (a, b) { return a.startSeconds - b.startSeconds; });
      if (!clips.length || recs.extra.trackName === ORIGINAL_TRACK) throw userError("Henüz kayıt yok. Orijinallerin altında, 2. track boş görünüyor.", "NO_RECORDINGS");
      var origs = await AU.readTakeClips({ sessionPath: info.path, trackName: ORIGINAL_TRACK });
      var originalClips = (origs.ok && origs.extra.trackName === ORIGINAL_TRACK) ? origs.extra.clips : [];

      detail(clips.length + " kayıt eşleniyor");
      var res = PS.alignTakesFromLiveClips(state.project, clips, { mode: $("voAlignMode").value, originalClips: originalClips });
      state.recClips = clips;
      state.lastPackage = null;

      var list = state.project.lines.filter(function (l) { return !hasBounds(selectedTake(l)); }).map(function (l) { return "Kaydı yok: " + l.originalName; });
      (res.merged || []).forEach(function (m) { list.push("Birleştirildi: " + m); });
      if (res.extraClips > 0) list.push(res.extraClips + " kayıt hiçbir repliğe bağlanmadı");
      var kind = res.unmatched ? "warn" : "ok";
      showResult("voStep2", kind, res.attached + "/" + res.totalLines + " replik eşlendi", {
        brief: res.attached + "/" + res.totalLines,
        sub: (recs.extra.trackIndex + 1) + ". track'te (" + recs.extra.trackName + ") " + clips.length + " kayıt bulundu." + (res.unmatched ? " Eksikleri kaydedip yeniden eşle ya da listeden elle bağla." : ""),
        list: list,
        listMax: 6,
        next: res.attached > 0,
        actions: res.unmatched || res.extraClips > 0 ? [LINES_ACTION] : []
      });
      setStatus(kind, res.unmatched ? res.unmatched + " repliğin kaydı yok." : "Bütün replikler eşlendi.");
    });
  });
  $("voAlignMode").addEventListener("change", function () { savePref("alignMode", $("voAlignMode").value); });

  // ADIM 3: session kaydet -> Audition'la tüm medyayı kopyala -> zip
  function packageForMixer() {
    runStep("voStep3", "Session kaydediliyor", async function () {
      var info = await requireSession();
      var s = projectStats(state.project);
      if (!state.project || !s.aligned) throw userError("Önce kayıtlarını eşle.");

      var saved = await AU.saveSession(info.path);
      if (!saved.ok) throw userError(saved.message, saved.code);
      PS.saveProject(state.project);

      // Paket = session'ın kullandığı sesler. Önce boyutu ve disk alanını kontrol et.
      var media = PS.sessionMediaSummary(info.path);
      var need = media.totalBytes * 2 + 300 * 1048576; // kopya + zip + pay
      var free = await PS.freeDiskBytes(info.path);
      if (free !== null && free < need) {
        throw userError("Diskte yer yok. Paket için yaklaşık " + fmtSize(need) + " gerekiyor, boş alan " + fmtSize(free) + ".", "NO_SPACE");
      }
      var bigKey = normPath(info.path) + "|" + media.totalBytes;
      if (media.totalBytes > BIG_PACKAGE_BYTES && state.bigPackageOk !== bigKey) {
        showResult("voStep3", "warn", "Paket çok büyük olacak: yaklaşık " + fmtSize(media.totalBytes), {
          sub: "Session " + media.count + " ses dosyası kullanıyor. En büyükleri aşağıda; gereksiz bir dosya varsa session'dan çıkar.",
          list: media.largest.map(function (f) { return fmtSize(f.size) + " · " + f.path; }),
          actions: [{ label: "Yine de paketle", run: function () { state.bigPackageOk = bigKey; packageForMixer(); } }]
        });
        setStatus("warn", "Paket yaklaşık " + fmtSize(media.totalBytes) + " olacak. Onayını bekliyorum.");
        return "hold";
      }

      var stage = PS.preparePackage(state.project, info.path);
      detail("Audition sesleri kopyalıyor");
      setProgress("voStep3", 0.2);
      var exp = await AU.exportSessionCopy(info.path, stage.sesxTarget);
      if (!exp.ok) {
        try { PS.removeTreeSync(stage.stagingDir); } catch (eRm) {}
        throw userError(exp.message, exp.code);
      }
      setProgress("voStep3", 0.55);
      detail("Paket düzenleniyor");
      var res;
      try {
        res = await PS.finalizePackageAsync(state.project, stage, {
          onProgress: function (p) { if (p.phase === "zip") { detail("Zip hazırlanıyor"); setProgress("voStep3", 0.7); } }
        });
      } catch (eZip) {
        if (!eZip.code && !Help.forError(eZip)) eZip.code = "PACKAGE_FAILED";
        throw eZip;
      }
      state.lastPackage = res;
      var pruned = PS.prunePackageZips(res.zipPath);
      var warnings = [];
      if (s.aligned < s.lines) warnings.push((s.lines - s.aligned) + " replik kayıtsız gidiyor");
      res.missingOriginals.forEach(function (n) { warnings.push("Orijinal bulunamadı: " + n); });
      res.missingMedia.forEach(function (n) { warnings.push("Session'da eksik ses: " + n); });
      media.missing.slice(0, 5).forEach(function (n) { warnings.push("Diskte bulunamayan (offline) ses: " + n); });
      showResult("voStep3", warnings.length ? "warn" : "ok", "Paket hazır · " + fmtSize(res.sizeBytes), {
        brief: fmtSize(res.sizeBytes),
        sub: baseName(res.zipPath) + " · " + res.lineCount + " replik, " + res.mediaCount + " ses dosyası." + (pruned ? " Önceki paket silindi." : ""),
        list: warnings,
        actions: [
          { label: "Klasörde göster", run: function () { PS.revealFile(res.zipPath); } },
          { label: "Yolu kopyala", run: function () { UI.copy(res.zipPath.replace(/\//g, "\\")); setStatus("ok", "Zip yolu kopyalandı."); } }
        ]
      });
      PS.revealFile(res.zipPath);
      setStatus("ok", "Paket hazır. Zip'i mixçiye gönder.");
    });
  }
  $("voPackageBtn").addEventListener("click", packageForMixer);

  // Panel odaktayken Ctrl+S: session'ı ve projeyi kaydeder. (v1.x'te her Ctrl+S tam paket
  // + zip üretiyordu; dev paketlerin bir sebebi buydu. Paket yalnızca düğmeyle yapılır.)
  document.addEventListener("keydown", function (e) {
    var key = String(e.key || "").toLowerCase();
    if (!((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === "s")) return;
    if (!state.role || state.busy || Gate.isOpen()) return;
    e.preventDefault();
    refreshSession().then(function (info) {
      if (!info) { setStatus("warn", "Kaydedilecek açık session yok."); return null; }
      return AU.saveSession(info.path).then(function (r) {
        if (state.project) { try { PS.saveProject(state.project); } catch (eSave) { log("Proje kaydedilemedi: " + eSave.message); } }
        setStatus(r.ok ? "ok" : "error", r.ok ? ("Kaydedildi: " + info.name) : r.message);
      });
    });
  }, true);

  /* ================================================================== */
  /*  MİXÇİ                                                               */
  /* ================================================================== */

  function populatePresets() {
    var sel = UI.clear($("mxPreset")), groups = {};
    PS.getAllExportPresets().forEach(function (p) {
      if (!groups[p.category]) sel.appendChild(groups[p.category] = el("optgroup", { label: p.category }));
      groups[p.category].appendChild(el("option", { value: p.id, text: p.name }));
    });
    var prefs = loadPrefs();
    if (prefs.mxPreset) sel.value = prefs.mxPreset;
    if (!sel.value) sel.value = DEFAULT_PRESET;
  }

  $("mxPreset").addEventListener("change", function () { savePref("mxPreset", $("mxPreset").value); state.lastExport = null; clearResult("mxStep3"); refreshGates(); });
  $("mxLevelMatch").addEventListener("change", function () { savePref("levelMatch", $("mxLevelMatch").checked); });
  $("mxOutInput").addEventListener("change", function () { savePref("mxOut", $("mxOutInput").value.trim()); });
  $("mxOutBtn").addEventListener("click", function () {
    pickFolderInto($("mxOutInput"), "mxOut", "Teslim klasörünü seç", $("mxOutInput").value.trim() || (state.project ? state.project.projectRootPath : ""));
  });

  // ADIM 1: paketi aç (zip/klasör/.sesx) ve session'ı Audition'da aç
  $("mxOpenBtn").addEventListener("click", function () {
    runStep("mxStep1", "Paket seçiliyor", async function () {
      var picked = await pick(function () {
        return PS.pickFileDialog("Seslendirenden gelen paketi seç",
          "Odium paketi (*.zip)|*.zip|Audition session (*.sesx)|*.sesx|Proje dosyası (project.json)|project.json|Tüm dosyalar|*.*", loadPrefs().mxLastDir || "");
      });
      if (!picked) return "cancel";
      savePref("mxLastDir", dirName(picked));
      detail(/\.zip$/i.test(picked) ? "Zip açılıyor" : "Paket okunuyor");
      var pkg = await PS.openPackageAsync(picked);
      var project = PS.loadProjectFromPath(pkg.projectJsonPath);
      state.project = project;
      state.lastExport = null;
      clearResult("mxStep2");
      clearResult("mxStep3");
      refreshLines();

      if (pkg.sesxPath) {
        detail("Session Audition'da açılıyor");
        var opened = await AU.openSession(pkg.sesxPath);
        if (!opened.ok) throw userError("Session açılamadı: " + opened.message, opened.code);
        state.sessionPath = (opened.extra && opened.extra.path) || pkg.sesxPath;
        state.sessionInfo = opened.extra || null;
        state.sessionProblem = null;
        renderSession();
      }

      var s = projectStats(project);
      if (!s.aligned) throw userError("Bu pakette eşlenmiş kayıt yok.", "NO_BOUNDS");
      var list = [];
      if (!pkg.sesxPath) list.push("Pakette .sesx yok; session'ı Audition'da elle aç.");
      if (s.aligned < s.lines) list.push((s.lines - s.aligned) + " repliğin kaydı yok (seslendiren eşlememiş).");
      showResult("mxStep1", list.length ? "warn" : "ok", "Paket açıldı · " + s.lines + " replik", {
        brief: s.lines,
        sub: pkg.root,
        list: list,
        next: true,
        actions: [{ label: "Klasörü aç", run: function () { PS.revealFolder(pkg.root); } }]
      });
      $("mxNoProject").open = false;
      setStatus("ok", "Paket açıldı. Mixini yap, bitince böl.");
    });
  });

  // ADIM 1 (alternatif): paket yok; session'daki track 1 (orijinal) + track 2 (kayıt) okunur
  $("mxFromSessionBtn").addEventListener("click", function () {
    runStep("mxStep1", "Session okunuyor", async function () {
      var info = await requireSession();
      if (PS.findSessionProject(info.path)) {
        throw userError("Bu session'ın zaten bir Odium projesi var (" + info.name + "). Doğrudan Böl adımına geçebilirsin.", "HAS_PROJECT");
      }
      var origIdx = Math.max(0, (parseInt($("mxOrigTrack").value, 10) || 1) - 1);
      var recIdx = Math.max(0, (parseInt($("mxRecTrack").value, 10) || 2) - 1);
      if (origIdx === recIdx) throw userError("Orijinal ve kayıt track'i aynı olamaz.", "SAME_TRACK");
      var t1 = await AU.readTakeClips({ sessionPath: info.path, trackIndex: origIdx });
      if (!t1.ok) throw userError("Orijinal track okunamadı: " + t1.message, t1.code);
      var t2 = await AU.readTakeClips({ sessionPath: info.path, trackIndex: recIdx });
      if (!t2.ok) throw userError("Kayıt track'i okunamadı: " + t2.message, t2.code);
      var project = PS.buildProjectFromMatchedTracks(t1.extra.clips, t2.extra.clips, {
        rootDir: dirName(info.path),
        projectName: baseName(info.path).replace(/\.sesx$/i, ""),
        exportPresetId: $("mxPreset").value
      });
      project.originalTrackName = t1.extra.trackName || ORIGINAL_TRACK;
      PS.saveProject(project);
      state.project = project;
      state.lastExport = null;
      var mi = project.matchInfo || {};
      var warnings = mi.warnings || [];
      showResult("mxStep1", warnings.length ? "warn" : "ok", mi.matchedLines + " replik eşlendi", {
        brief: mi.matchedLines,
        sub: (origIdx + 1) + ". track'te (" + t1.extra.trackName + ") " + mi.originals + " orijinal, " + (recIdx + 1) + ". track'te " + mi.recordings + " kayıt.",
        list: warnings,
        next: true
      });
      $("mxNoProject").open = false;
      setStatus("ok", "Eşlendi. Mixini yap, bitince böl.");
    });
  });

  async function splitWith(mixPath) {
    var levelMatch = $("mxLevelMatch").checked;
    detail("Repliklere bölünüyor");
    var res = await PS.splitMixAsync(state.project, mixPath, {
      levelMatch: levelMatch,
      extensionDir: extensionDir(),
      onProgress: function (p) {
        if (p.phase === "measure") detail("Orijinal düzeyleri ölçülüyor " + p.completed + "/" + p.total);
        if (p.phase === "split") { setProgress("mxStep2", 0.35 + 0.65 * p.completed / p.total); detail("Bölünüyor " + p.completed + "/" + p.total); }
      }
    });
    state.lastExport = null;
    var list = [];
    res.failed.forEach(function (f) { list.push("Hata: " + f); });
    res.silent.forEach(function (n) { list.push("Sessiz parça: " + n); });
    res.skipped.forEach(function (n) { list.push("Kaydı yok, atlandı: " + n); });
    res.warnings.forEach(function (w) { list.push(w); });
    if (res.silent.length && res.silent.length === res.split) {
      throw userError("Mixdown'daki bütün parçalar sessiz. Kayıt track'i susturulmuş olabilir.", "ALL_SILENT");
    }
    var kind = res.failed.length ? "error" : (list.length ? "warn" : "ok");
    showResult("mxStep2", kind, res.split + " parça hazır", {
      brief: res.split,
      sub: baseName(mixPath) + (res.mixDuration ? " (" + fmtSec(res.mixDuration) + ")" : "") + (levelMatch && res.leveled ? " bölündü, " + res.leveled + " parça orijinal düzeyine çekildi." : " bölündü."),
      list: list,
      listMax: 10,
      next: res.split > 0
    });
    if (res.failed.length) setStepState("mxStep2", "error");
    setStatus(kind, res.failed.length ? res.failed.length + " parça bölünemedi." : "Bölündü. Teslim edebilirsin.");
  }

  function stampForFile() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  // ADIM 2: Audition mixdown (orijinal track susturulur) -> böl
  $("mxMixdownBtn").addEventListener("click", function () {
    runStep("mxStep2", "Audition mixdown hazırlıyor", async function () {
      var info = await requireSession();
      if (!state.project) throw userError("Önce paketi aç.");
      if (!projectStats(state.project).aligned) throw userError("Bu projede eşlenmiş kayıt yok; bölünecek bir şey yok.", "NO_BOUNDS");
      var muteName = state.project.originalTrackName || ORIGINAL_TRACK;
      var started = await AU.mixdownStart(info.path, [muteName]);
      if (!started.ok) throw userError(started.code === "MIXDOWN_DISABLED" ? "Audition mixdown'u başlatmadı." : started.message, started.code);
      if (!started.extra || !started.extra.muted) log("Not: '" + muteName + "' track'i bulunamadı; mixdown tüm açık track'leri içerir.");
      var finished = null;
      try {
        var t0 = Date.now();
        var ready = false;
        while (Date.now() - t0 < 45 * 60 * 1000) {
          var poll = await AU.mixdownPoll();
          if (!poll.ok) throw userError("Mixdown takibi koptu: " + poll.message, poll.code);
          if (poll.extra && poll.extra.ready) { ready = true; break; }
          // Audition mixdown belgesini birkaç dakika içinde hiç açmadıysa bir şey ters gitti.
          if (poll.extra && !poll.extra.found && Date.now() - t0 > 5 * 60 * 1000) {
            throw userError("Audition 5 dakikadır mixdown üretmedi.", "MIXDOWN_TIMEOUT");
          }
          detail("Audition mixdown hazırlıyor · " + Math.round((Date.now() - t0) / 1000) + " sn");
          await wait(500);
        }
        if (!ready) throw userError("Audition mixdown'u zamanında bitiremedi.", "MIXDOWN_TIMEOUT");
        var outPath = state.project.projectRootPath.replace(/\/+$/, "") + "/Audio/Mix/mixdown_" + stampForFile() + ".wav";
        detail("Mixdown diske yazılıyor");
        finished = await AU.mixdownFinish(outPath);
        if (!finished.ok) throw userError(finished.message, finished.code);
      } finally {
        if (!finished || !finished.ok) { try { await AU.mixdownFinish("", true); } catch (eCancel) {} }
      }
      setProgress("mxStep2", 0.35);
      var mixPath = (finished.extra && finished.extra.path) || outPath;
      await splitWith(mixPath);
      var pruned = PS.pruneOldMixdowns(state.project, mixPath);
      if (pruned) log("Eski mixdown dosyaları silindi: " + pruned);
    });
  });

  // ADIM 2 (alternatif): mixçinin kendi aldığı mixdown dosyası
  $("mxOwnMixBtn").addEventListener("click", function () {
    runStep("mxStep2", "Mixdown dosyası seçiliyor", async function () {
      if (!state.project) throw userError("Önce paketi aç.");
      var picked = await pick(function () {
        return PS.pickFileDialog("Mixdown dosyasını seç (session'ın başından sonuna, tek dosya)",
          "Ses dosyaları|*.wav;*.aif;*.aiff;*.flac;*.mp3;*.ogg;*.m4a|Tüm dosyalar|*.*", state.project.projectRootPath);
      });
      if (!picked) return "cancel";
      setProgress("mxStep2", 0.2);
      await splitWith(picked);
    });
  });

  // ADIM 3: orijinal adlarla teslim
  $("mxExportBtn").addEventListener("click", function () {
    runStep("mxStep3", "Dosyalar yazılıyor", async function () {
      if (!state.project) throw userError("Önce paketi aç.");
      var res = await PS.exportLinesAsync(state.project, {
        presetId: $("mxPreset").value,
        outDir: $("mxOutInput").value.trim(),
        extensionDir: extensionDir(),
        onProgress: function (p) { setProgress("mxStep3", p.completed / Math.max(1, p.total)); detail("Yazılıyor " + p.completed + "/" + p.total); }
      });
      state.lastExport = res;
      var list = [];
      res.failed.forEach(function (f) { list.push("Hata: " + f); });
      res.missing.forEach(function (m) { list.push("Kaynak yok: " + m); });
      res.skipped.forEach(function (s) { list.push(s.name + ": " + s.reason); });
      if (!res.exported) throw userError("Hiç dosya yazılmadı. Önce mixdown'ı repliklere böl.", "NOTHING_EXPORTED");
      var kind = res.failed.length || res.missing.length ? "error" : (res.skipped.length ? "warn" : "ok");
      showResult("mxStep3", kind, res.exported + " dosya teslime hazır", {
        brief: res.exported,
        sub: res.exportDir + " · " + res.preset,
        list: list,
        listMax: 10,
        actions: [{ label: "Klasörü aç", run: function () { PS.revealFolder(res.exportDir); } }]
      });
      if (kind === "error") setStepState("mxStep3", "error");
      PS.revealFolder(res.exportDir);
      setStatus(kind, kind === "ok" ? "Teslime hazır. Dosyalar orijinal adlarıyla." : "Bitti, uyarılara bak.");
    });
  });

  /* ================================================================== */
  /*  Yardım                                                              */
  /* ================================================================== */

  var HELP_ACTIONS = {
    refresh: { label: "Session'ı yeniden oku", run: function () { if (state.role) { UI.closeSheets(); rereadSession(); } } },
    report: { label: "Hata raporunu kopyala", run: function (b) { b.textContent = copyReport() ? "Kopyalandı" : "Kopyalanamadı"; } },
    lines: { label: "Replik listesini aç", run: function () { UI.closeSheets(); openLines(); } },
    ffmpeg: { label: "FFmpeg'i yeniden ara", run: function (b) { b.textContent = findFfmpeg() ? "FFmpeg bulundu" : "Bulunamadı"; } },
    tools: { label: "Gelişmiş araçlar", run: function () { openTools(); } }
  };
  function helpButtons(acts) {
    return acts.filter(function (a) {
      if (a === "lines") return infos.length > 0;
      if (a === "refresh") return !!state.role;
      return true;
    }).map(function (a) {
      var b = el("button", { class: "btn", type: "button", text: HELP_ACTIONS[a].label, onclick: function () { HELP_ACTIONS[a].run(b); } });
      return b;
    });
  }

  function topicNode(topic, open) {
    var acts = helpButtons(topic.act || []);
    return el("details", { class: "topic", "data-topic": topic.id, open: !!open }, [
      el("summary", { text: topic.title }), stepList(topic.steps), acts.length ? el("div", { class: "acts" }, acts) : null
    ]);
  }

  function renderTips() {
    stepsOf("voice").concat(stepsOf("mixer")).forEach(function (s) {
      var box = UI.clear($(s.id).querySelector(".tips"));
      box.appendChild(el("summary", { text: "Bu adımda takılırsan" }));
      Help.forStep(s.id).forEach(function (t) { box.appendChild(topicNode(t)); });
    });
  }

  // "Takıldım": önce ekranla ilgili konular, sonra hepsi; arama yazdıkça süzer.
  function openHelp(topicId) {
    var input = el("input", { class: "input", type: "search", placeholder: "Ne oldu? Örn. kayıt yok, zip, şifre", "aria-label": "Yardımda ara", spellcheck: "false" });
    var list = el("div");
    var place = Gate.isOpen() ? "gate" : state.view;

    function add(title, topics, openId) {
      if (!topics.length) return;
      list.appendChild(el("h3", { class: "group", text: title }));
      topics.forEach(function (t) { list.appendChild(topicNode(t, t.id === openId)); });
    }
    function draw() {
      UI.clear(list);
      if (input.value.trim()) {
        var found = Help.search(input.value);
        if (found.length) add(found.length + " sonuç", found, found.length === 1 ? found[0].id : "");
        else {
          list.appendChild(el("p", { class: "fine", text: "Bununla ilgili bir konu yok. Hata raporunu kopyalayıp ekibe gönder, birlikte bakalım." }));
          list.appendChild(el("div", { class: "acts" }, helpButtons(["report"])));
        }
        return;
      }
      var first = topicId ? [Help.get(topicId)] : [];
      var here = place ? Help.forStep(place) : [];
      if (first.length) add("Senin durumun", first, topicId);
      here = here.filter(function (t) { return first.indexOf(t) < 0; });
      add(place === "gate" ? "Giriş yaparken" : "Bu adımda", here);
      add("Bütün konular", Help.topics.filter(function (t) { return first.indexOf(t) < 0 && here.indexOf(t) < 0; }));
    }
    input.addEventListener("input", draw);
    UI.sheet({ title: "Nerede takıldın?", full: true, body: [el("div", { class: "search" }, [UI.icon("search"), input]), list] });
    draw();
    if (!topicId) input.focus();
  }
  $("reportBtn").addEventListener("click", copyReport);
  $("stuckBtn").addEventListener("click", function () {
    var r = results[state.view];
    openHelp(state.sessionProblem && state.role && !(r && r.kind === "error") && stepDef(state.view).session ? (Help.forError(state.sessionProblem) || {}).id : "");
  });

  /* ================================================================== */
  /*  Gelişmiş araçlar (yardımdan ya da ↑↑↓↓←→←→ B A)                     */
  /* ================================================================== */

  function findFfmpeg() {
    var p = PS.resolveFfmpegPath({ refresh: true, extensionDir: extensionDir() });
    log("Eklenti klasörü: " + extensionDir());
    setStatus(p ? "ok" : "error", p ? ("FFmpeg: " + p) : "FFmpeg bulunamadı. Kurulumu yeniden çalıştır.");
    return p;
  }

  function healthReport() {
    if (!state.project) { setStatus("warn", "Yüklü proje yok."); return; }
    var s = projectStats(state.project);
    log("Sağlık: " + s.lines + " replik, " + s.aligned + " kayıtlı, " + s.split + " bölünmüş. Kök: " + state.project.projectRootPath);
    state.project.lines.forEach(function (l) {
      var t = selectedTake(l);
      log("  " + l.lineId + "  " + l.originalName + "  " + (t ? (t.sourceKind + " " + (hasBounds(t) ? fmtSec(t.mixStart) + "-" + fmtSec(t.mixEnd) : "") + (t.fileAbsolutePath ? " " + t.fileAbsolutePath : "")) : "kayıt yok"));
    });
    setStatus("ok", "Sağlık raporu kayıtta.");
  }

  function openTools() {
    if (logView) return;
    function tool(label, run) { return el("button", { class: "btn", type: "button", text: label, onclick: run }); }
    logView = el("pre", { class: "log", tabindex: "0" });
    UI.sheet({ title: "Gelişmiş araçlar", body: [
      el("div", { class: "grid2" }, [
        tool("Audition API'sini tara", function () { AU.probeApi().then(function (r) { log("--- Audition API ---\n" + r.message); setStatus(r.ok ? "ok" : "error", r.ok ? "API taraması kayıtta." : r.message); }); }),
        tool("FFmpeg'i bul", findFfmpeg),
        tool("Proje klasörünü aç", function () {
          if (state.project && state.project.projectRootPath) PS.revealFolder(state.project.projectRootPath); else { setStatus("warn", "Yüklü proje yok."); }
        }),
        tool("Sağlık kontrolü", healthReport),
        tool("Hata raporunu kopyala", copyReport)
      ]), logView
    ], onClose: function () { logView = null; } });
    flushLog();
  }

  (function setupKonami() {
    var seq = ["arrowup", "arrowup", "arrowdown", "arrowdown", "arrowleft", "arrowright", "arrowleft", "arrowright", "b", "a"];
    var pos = 0;
    document.addEventListener("keydown", function (e) {
      var k = String(e.key || "").toLowerCase();
      pos = k === seq[pos] ? pos + 1 : (k === seq[0] ? 1 : 0);
      if (pos === seq.length) { pos = 0; openTools(); }
    });
  })();

  /* ================================================================== */
  /*  Hesap                                                               */
  /* ================================================================== */

  // Sunucu oturumu kapattıysa giriş ekranına döner; süren işlem varsa bitmesini bekler.
  function lock() {
    if (state.busy) { state.lockWhenIdle = true; return; }
    state.lockWhenIdle = false;
    UI.closeSheets();
    $("app").hidden = true;
    Gate.open("Oturumun kapanmış. Yeniden giriş yap, kaldığın yerden devam edersin.");
  }

  function verifySession() {
    if (!Auth.user()) return;
    Auth.verify().then(function (r) {
      if (r === "closed") lock();
      else if (Gate.isOpen()) Gate.close();
    });
  }

  function accountForm(title, note, o) {
    var body = el("div");
    o.errorHelp = function (e) {
      if (e.code === "SESSION_EXPIRED" || e.code === "ACCOUNT_DISABLED") verifySession();
      return null;
    };
    var form = UI.form(o);
    if (note) body.appendChild(el("p", { class: "sheet-note", text: note }));
    body.appendChild(form.node);
    var sheet = UI.sheet({ title: title, body: [body] });
    form.focus();
    return { sheet: sheet, body: body };
  }
  function showNewCode(view, text, code) {
    UI.clear(view.body);
    view.body.appendChild(el("p", { class: "sheet-note", text: text }));
    view.body.appendChild(Gate.recoveryCard(code));
    view.body.appendChild(el("button", { class: "btn btn-primary block", type: "button", text: "Kodu sakladım", onclick: view.sheet.close }));
  }
  var CURRENT_FIELD = { name: "current", label: "Şu anki şifren", type: "password", autocomplete: "current-password" };

  function openPassword() {
    var view = accountForm("Şifremi değiştir", "Öteki bilgisayarlardaki oturumların kapanır.", {
      fields: [CURRENT_FIELD, { name: "next", label: "Yeni şifren", type: "password", autocomplete: "new-password", hint: "En az " + Gate.MIN_PASSWORD + " karakter.", check: function (v, all) {
        return v === all.current ? "Yeni şifre eskisiyle aynı." : Gate.passwordProblem(v, { username: Auth.user().username });
      } }],
      button: "Şifremi değiştir", busy: "Değiştiriliyor",
      submit: function (v) {
        return Auth.changePassword(v.current, v.next).then(function (r) { showNewCode(view, "Şifren değişti. Kurtarma kodun da yenilendi; eskisi artık geçmez.", r.recoveryCode); });
      }
    });
  }
  function openEmail() {
    var view = accountForm("E-posta adresim", "Giriş bilgini unutursan kullanıcı adın ve sıfırlama kodun bu adrese gelir. Başka bir şey gönderilmez.", {
      fields: [{ name: "email", label: "E-posta", type: "email", optional: true, value: Auth.user().email, hint: "Silmek için boş bırak." }, CURRENT_FIELD],
      button: "Kaydet", busy: "Kaydediliyor",
      submit: function (v) { return Auth.changeEmail(v.current, v.email).then(function () { view.sheet.close(); setStatus("ok", "E-posta adresin kaydedildi."); }); }
    });
  }
  function openRecovery() {
    var view = accountForm("Yeni kurtarma kodu", "Şifreni unutursan yenisini bu kodla kendin belirlersin. Yeni kod alınca eskisi geçmez olur.", {
      fields: [CURRENT_FIELD], button: "Yeni kod al", busy: "Alınıyor",
      submit: function (v) { return Auth.newRecoveryCode(v.current).then(function (r) { showNewCode(view, "Kod bir daha gösterilmez. Not defterine ya da telefonuna kaydet.", r.recoveryCode); }); }
    });
  }

  /* ---------------- yönetici: kullanıcılar ---------------- */

  function menuItem(label, side, act) {
    var b = el("button", { type: "button", onclick: function () { act(b); } }, [el("span", { text: label }), el("span", { class: "menu-side", text: side || "" })]);
    return el("li", {}, [b]);
  }
  function userState(u) {
    if (u.disabled) return "kapalı";
    if (u.must_change) return "ilk girişi bekleniyor";
    if (u.is_admin) return "yönetici";
    return u.last_login_at ? "son giriş " + new Date(u.last_login_at).toLocaleDateString("tr-TR") : "";
  }
  function newTempPassword() {
    var set = "abcdefghjkmnpqrstuvwxyz23456789", bytes = window.crypto.getRandomValues(new Uint8Array(10)), out = "";
    for (var i = 0; i < bytes.length; i++) out += (i === 5 ? "-" : "") + set.charAt(bytes[i] % set.length);
    return out;
  }

  function openInvite(current, done) {
    var view = accountForm("Davet kodu", "Yeni kayıt olacak kişi bu kodu yazar. Kodu değiştirince eskisi geçersiz olur; var olan hesaplar etkilenmez.", {
      fields: [{ name: "code", label: "Yeni kod", value: "ODIUM-" + newTempPassword().slice(0, 5).toUpperCase(), hint: "Hazır geleni kullan ya da kendin yaz.", check: function (v) {
        return /^[A-Za-z0-9][A-Za-z0-9 -]{4,38}[A-Za-z0-9]$/.test(v.trim()) && v.replace(/[^A-Za-z0-9]/g, "").length >= 6 ? "" : "En az 6 karakter; İngilizce harf, rakam ve tire.";
      } }],
      button: "Kodu değiştir", busy: "Kaydediliyor",
      submit: function (v) {
        return Auth.admin("invite", { code: v.code }).then(function (r) {
          done();
          UI.clear(view.body);
          view.body.appendChild(el("p", { class: "sheet-note", text: "Yeni davet kodu hazır. Eskisi artık geçmez." }));
          view.body.appendChild(Gate.recoveryCard(r.inviteCode));
          view.body.appendChild(el("button", { class: "btn btn-primary block", type: "button", text: "Tamam", onclick: view.sheet.close }));
        });
      }
    });
    view.body.insertBefore(Gate.recoveryCard(current), view.body.children[1]);
  }

  // user yoksa yeni hesap açar.
  function openSetPassword(user, done) {
    var view = accountForm(user ? user.username + ": yeni şifre" : "Kullanıcı ekle", "Kişi bu şifreyle girince panel ona kendi kullanıcı adını ve şifresini belirletir." + (user ? " Şimdiki şifresi ve açık oturumları geçersiz olur." : ""), {
      fields: [
        user ? null : { name: "username", label: "Kullanıcı adı", check: Gate.nameProblem },
        { name: "password", label: "Geçici şifre", value: newTempPassword(), hint: "İstersen değiştir. 14 gün geçerli.", check: function (v, all) { return Gate.passwordProblem(v, { username: user ? user.username : all.username }); } }
      ].filter(Boolean),
      button: user ? "Şifresini değiştir" : "Hesabı aç", busy: "Kaydediliyor",
      submit: function (v) {
        return Auth.adminSetPassword(user ? user.username : v.username, v.password, !user).then(function (r) {
          done();
          UI.clear(view.body);
          view.body.appendChild(el("p", { class: "sheet-note", text: "Hazır. Bunu " + r.username + " kişisine gönder; şifre bir daha gösterilmez." }));
          view.body.appendChild(Gate.recoveryCard(v.password, "Şifreyi kopyala"));
          view.body.appendChild(el("button", { class: "btn btn-primary block", type: "button", text: "Tamam", onclick: view.sheet.close }));
        });
      }
    });
  }

  function openUser(user, done) {
    var error = el("div", { class: "form-error", role: "alert" });
    // Sunucuya giden tek dokunuşluk işlem; bitince liste yenilenir.
    function run(action, body) {
      return function (b) {
        b.disabled = true;
        error.textContent = "";
        body.username = user.username;
        Auth.admin(action, body).then(function () { sheet.close(); done(); }, function (e) {
          b.disabled = false;
          error.textContent = e.message;
          if (e.code === "SESSION_EXPIRED" || e.code === "ACCOUNT_DISABLED") verifySession();
        });
      };
    }
    function twice(action, body) {
      var go = run(action, body);
      return function (b) {
        if (b.getAttribute("data-sure")) { go(b); return; }
        b.setAttribute("data-sure", "1");
        b.lastChild.textContent = "emin misin? bir daha bas";
      };
    }
    var sheet = UI.sheet({ title: user.username, body: [
      el("p", { class: "sheet-note", text: userState(user) }),
      el("ul", { class: "menu" }, [
        menuItem("Şifresini değiştir", "", function () { sheet.close(); openSetPassword(user, done); }),
        user.is_admin ? menuItem("Yöneticiliği al", "", twice("role", { admin: false })) : menuItem("Yönetici yap", "", twice("role", { admin: true })),
        user.disabled ? menuItem("Hesabı aç", "", run("disable", { disabled: false })) : menuItem("Hesabı kapat", "", twice("disable", { disabled: true })),
        menuItem("Hesabı sil", "", twice("remove", {}))
      ]),
      error
    ] });
  }

  function openUsers() {
    var body = el("div"), me = Auth.usernameKey(Auth.user().username);
    var sheet = UI.sheet({ title: "Kullanıcılar", full: true, body: [body] });
    function load() {
      if (!body.firstChild) body.appendChild(el("p", { class: "sheet-note", text: "Yükleniyor…" }));
      Promise.all([Auth.admin("users"), Auth.admin("invite")]).then(function (r) {
        UI.clear(body);
        body.appendChild(el("ul", { class: "menu" }, [
          menuItem("Kullanıcı ekle", "", function () { openSetPassword(null, load); }),
          menuItem("Davet kodu", r[1].inviteCode, function () { openInvite(r[1].inviteCode, load); })
        ]));
        body.appendChild(el("p", { class: "sheet-note users-count", text: r[0].users.length + " kullanıcı" }));
        body.appendChild(el("ul", { class: "menu" }, r[0].users.map(function (u) {
          var own = Auth.usernameKey(u.username) === me;
          return menuItem(u.username, own ? "sen" : userState(u), function () { if (own) sheet.close(); else openUser(u, load); });
        })));
      }, function (e) {
        UI.clear(body);
        body.appendChild(el("p", { class: "sheet-note", text: e.message }));
        body.appendChild(el("button", { class: "btn block", type: "button", text: "Yeniden dene", onclick: function () { UI.clear(body); load(); } }));
        if (e.code === "SESSION_EXPIRED" || e.code === "ACCOUNT_DISABLED" || e.code === "NOT_ADMIN") verifySession();
      });
    }
    load();
  }

  $("accountBtn").addEventListener("click", function () {
    var user = Auth.user(), info = Gate.serverInfo();
    if (!user) return;
    var sheet = UI.sheet({ title: user.username, body: [el("ul", { class: "menu" }, [
      ["Şifremi değiştir", "", openPassword],
      user.isAdmin ? ["Kullanıcılar", "yönetici", openUsers] : null,
      (info && info.mail) || user.email ? ["E-posta adresim", user.email || "eklenmemiş", openEmail] : null,
      ["Yeni kurtarma kodu al", user.hasRecovery ? "" : "henüz yok", openRecovery],
      ["Güncelleme var mı bak", "sürüm " + CURRENT_VERSION, function (b) {
        b.lastChild.textContent = "bakılıyor";
        checkForUpdate().then(function (ok) { b.lastChild.textContent = state.update ? state.update.version + " hazır" : ok ? "en güncel sürüm" : "bağlanılamadı"; });
      }],
      ["Gelişmiş araçlar", "", openTools],
      ["Çıkış yap", "", function () {
        if (state.busy) { setStatus("warn", "İşlem bitince çıkış yapabilirsin."); return; }
        sheet.close();
        Auth.logout();
        $("app").hidden = true;
        Gate.open();
      }]
    ].filter(Boolean).map(function (m) { return menuItem(m[0], m[1], m[2]); }))] });
  });

  /* ================================================================== */
  /*  Güncelleme                                                          */
  /* ================================================================== */

  function cmpVer(a, b) {
    a = String(a || "0").split(".");
    b = String(b || "0").split(".");
    for (var i = 0; i < Math.max(a.length, b.length); i++) {
      var x = parseInt(a[i] || "0", 10), y = parseInt(b[i] || "0", 10);
      if (x > y) return 1;
      if (x < y) return -1;
    }
    return 0;
  }

  function openUrl(u) {
    try { if (window.cep && window.cep.util && window.cep.util.openURLInDefaultBrowser) { window.cep.util.openURLInDefaultBrowser(u); return; } } catch (e) {}
    try { nodeReq()("child_process").spawn("cmd", ["/c", "start", "", u], { detached: true }).on("error", function () {}); } catch (e2) {}
  }

  // Bağlantıyı yönlendirmeleri izleyerek açar; 30 sn veri gelmezse vazgeçer.
  function request(url, onResponse, onError, depth) {
    var failed = false;
    function fail(e) { if (!failed) { failed = true; onError(e); } }
    var req = nodeReq()("https").get(url, { headers: { "User-Agent": "OdiumAuditionPlugin" } }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if ((depth || 0) > 5) { fail(new Error("çok fazla yönlendirme")); return; }
        request(new URL(res.headers.location, url).href, onResponse, onError, (depth || 0) + 1);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); fail(new Error("HTTP " + res.statusCode)); return; }
      res.on("aborted", function () { fail(new Error("bağlantı koptu")); });
      res.on("error", fail);
      onResponse(res);
    });
    req.setTimeout(30000, function () { req.abort(); fail(new Error("sunucu yanıt vermiyor")); });
    req.on("error", fail);
  }

  function getText(url) {
    var viaFetch = typeof fetch === "function" ? Promise.race([
      fetch(url, { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); }),
      wait(12000).then(function () { throw new Error("zaman aşımı"); })
    ]) : Promise.reject(new Error("fetch yok"));
    return viaFetch.then(null, function () {
      return new Promise(function (resolve, reject) {
        request(url, function (res) {
          var parts = [];
          res.on("data", function (c) { parts.push(c); });
          res.on("end", function () { resolve(nodeReq()("buffer").Buffer.concat(parts).toString("utf8")); });
        }, reject);
      });
    });
  }

  // GitHub API dosyayı base64 içinde, raw adresi düz JSON olarak verir.
  function parseManifest(text) {
    var m = JSON.parse(text);
    if (m && m.content && m.encoding === "base64") {
      var bin = atob(String(m.content).replace(/\s/g, "")), bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      m = JSON.parse(new TextDecoder("utf-8").decode(bytes));
    }
    if (!m || !m.version) throw new Error("sürüm bilgisi yok");
    return m;
  }

  // Sürüm bilgisini ve hesap sunucusunun adresini getirir. true: ulaşıldı.
  function checkForUpdate() {
    var urls = window.OdiumConfig.updateManifestUrls;
    function next(i) {
      if (i >= urls.length) return Promise.resolve(false);
      return getText(urls[i] + (urls[i].indexOf("?") < 0 ? "?" : "&") + "_=" + Date.now()).then(parseManifest).then(function (m) {
        if (m.authUrl && Auth.setServer(m.authUrl)) log("Hesap sunucusu: " + m.authUrl);
        if (cmpVer(m.version, CURRENT_VERSION) > 0) {
          state.update = m;
          log("Yeni sürüm: " + m.version + (m.notes ? " (" + m.notes + ")" : ""));
          renderUpdate(m.version + " sürümü hazır.", "Güncelle", false);
        }
        return true;
      }).then(null, function (e) { log("Güncelleme bilgisi alınamadı: " + e.message); return next(i + 1); });
    }
    return next(0);
  }

  function renderUpdate(text, label, disabled) {
    each(document.querySelectorAll(".update"), function (box) {
      UI.clear(box);
      box.appendChild(el("span", { text: text, title: state.update && state.update.notes }));
      box.appendChild(el("button", { class: "btn btn-primary", type: "button", text: label, disabled: disabled, onclick: runUpdate }));
      box.hidden = false;
    });
  }

  function downloadSetup(url, dest, onProgress) {
    var fs = nodeReq()("fs");
    return new Promise(function (resolve, reject) {
      var file = null;
      function fail(e) {
        if (file) file.destroy();
        fs.unlink(dest, function () {});
        reject(e);
      }
      request(url, function (res) {
        var total = Number(res.headers["content-length"]) || 0, got = 0, first = null;
        file = fs.createWriteStream(dest);
        file.on("error", fail);
        file.on("finish", function () {
          if (total && got !== total) { fail(new Error("dosya eksik indi")); return; }
          if (first !== "MZ") { fail(new Error("inen dosya kurulum dosyası değil")); return; }
          resolve(dest);
        });
        res.on("data", function (c) {
          if (first === null) first = c.slice(0, 2).toString("latin1");
          got += c.length;
          if (total) onProgress(got / total);
        });
        res.pipe(file);
      }, fail);
    });
  }

  function runUpdate() {
    var url = state.update && (state.update.setupUrl || state.update.url) || "";
    if (!/^https:\/\//i.test(url)) return;
    if (!/\.exe(\?|$)/i.test(url)) { openUrl(url); return; }
    if (state.busy) { setStatus("warn", "Süren işlem bitince güncelle."); return; }
    var version = state.update.version, shown = -1;
    renderUpdate(version + " indiriliyor", "Bekle", true);
    var req = nodeReq();
    var dest = req("path").join(req("os").tmpdir(), "OdiumAuditionPluginSetup_" + Date.now() + ".exe");
    downloadSetup(url, dest, function (f) {
      var pct = Math.floor(f * 100);
      if (pct !== shown) { shown = pct; renderUpdate(version + " indiriliyor", "%" + pct, true); }
    }).then(function () {
      return new Promise(function (resolve, reject) {
        var child = req("child_process").spawn(dest, [], { detached: true, stdio: "ignore" });
        child.on("error", reject);
        child.unref();
        setTimeout(resolve, 1500);
      });
    }).then(function () {
      renderUpdate("Kurulum açıldı. Çalışmanı kaydet, Audition'ı kapat ve kurulumu bitir.", "Açıldı", true);
    }, function (e) {
      log("Güncelleme hatası: " + e.message);
      renderUpdate("İndirilemedi (" + e.message + "). Tarayıcıda açıldı; inen dosyayı çalıştır.", "Yeniden dene", false);
      openUrl(url);
    });
  }

  /* ================================================================== */
  /*  Başlangıç                                                           */
  /* ================================================================== */

  function enterApp() {
    $("app").hidden = false;
    $("accountBtn").textContent = Auth.user() ? Auth.user().username : "Hesabım";
    if (state.role) { poll(); return; } // oturum yenilendi: kaldığı yerden
    var role = loadPrefs().role;
    if (role === "voice" || role === "mixer") enterRole(role); else showHome();
  }

  document.addEventListener("keydown", function (e) { if (e.key === "Tab" || /^Arrow/.test(e.key)) document.body.classList.add("kbd"); }, true);
  document.addEventListener("mousedown", function () { document.body.classList.remove("kbd"); }, true);

  (function init() {
    var prefs = loadPrefs();
    populatePresets();
    renderTips();
    if (prefs.voFolder) $("voFolderInput").value = prefs.voFolder;
    if (prefs.voGap) $("voGapInput").value = prefs.voGap;
    if (prefs.alignMode) $("voAlignMode").value = prefs.alignMode;
    if (typeof prefs.levelMatch === "boolean") $("mxLevelMatch").checked = prefs.levelMatch;
    if (prefs.mxOut) $("mxOutInput").value = prefs.mxOut;
    log("Panel yüklendi: Odium Audition Plugin v" + CURRENT_VERSION + " · eklenti klasörü " + extensionDir());

    // Panel mixdown ortasında kapandıysa susturulan track'leri geri aç, geçici belgeyi kapat.
    AU.mixdownFinish("", true);
    PS.warmFfmpeg(extensionDir());

    function manifestDone() { Gate.serverChanged(); verifySession(); }
    Gate.init({ onEnter: enterApp, openHelp: openHelp, retry: function () { checkForUpdate().then(manifestDone); } });
    if (Auth.isOpen()) enterApp(); else Gate.open("", true);
    checkForUpdate().then(manifestDone);
    setInterval(function () { if (!Gate.isOpen()) verifySession(); }, 6 * 3600000);
  })();
})();
