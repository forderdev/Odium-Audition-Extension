(function () {
  (window.__odiumAuthShards = window.__odiumAuthShards || []).push({ order: 30, shift: 7, u: [124, 116], p: [112, 121, 112, 122, 56, 57, 58, 59] });

  /* ==================================================================
     Odium Audition Plugin - panel
     İki rol, her biri üç adım:
       Seslendiren: orijinalleri diz -> kaydı eşle -> mixçiye paket gönder
       Mixçi:       paketi aç -> mixdown al + böl -> orijinal isimlerle export
     Tüm Audition işlemleri, panelin takip ettiği session'ı hedefler
     (kullanıcı bir WAV'a çift tıklasa bile yanlış belgeye yazılmaz).
     ================================================================== */

  var PS = window.ProjectStore;
  var AU = window.AuditionBridge;
  var ORIGINAL_TRACK = "ORIGINAL_REF";
  var CURRENT_VERSION = PS.APP_VERSION;
  var UPDATE_MANIFEST_URL = "https://api.github.com/repos/forderdev/Odium-Audition-Extension/contents/AU-Dub-Panel/version.json?ref=main";
  var PREFS_KEY = "odium.prefs.v2";

  var state = {
    role: null,
    project: null,
    sessionPath: "",
    sessionInfo: null,
    busy: false,
    recClips: [],
    lastPackage: null,
    lastExport: null,
    update: null
  };

  function $(id) { return document.getElementById(id); }

  /* ------------------------------------------------------------------ */
  /*  Log, durum çubuğu, hata raporu                                      */
  /* ------------------------------------------------------------------ */

  var logLines = [];
  var logTimer = null;

  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }

  function log(message) {
    String(message).split("\n").forEach(function (ln) {
      logLines.push(stamp() + "  " + ln);
    });
    if (logLines.length > 3000) logLines.splice(0, logLines.length - 3000);
    if (!logTimer) logTimer = setTimeout(flushLog, 80);
  }

  function flushLog() {
    logTimer = null;
    var el = $("log");
    if (!el || $("advancedPanel").classList.contains("hidden")) return;
    el.textContent = logLines.slice(-600).join("\n");
    el.scrollTop = el.scrollHeight;
  }

  function setStatus(kind, text) {
    $("statusBar").setAttribute("data-state", kind);
    $("statusText").textContent = text;
    log("[" + kind + "] " + text);
  }

  function copyText(text) {
    try {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  function errorReport() {
    var p = state.project;
    var head = [
      "Odium Audition Plugin v" + CURRENT_VERSION,
      "Rol: " + (state.role || "-"),
      "Session: " + (state.sessionPath || "-"),
      "Proje: " + (p ? (p.projectName + " / " + p.lines.length + " replik / kök " + p.projectRootPath) : "-"),
      "FFmpeg: " + (PS.resolveFfmpegPath({ extensionDir: extensionDir() }) || "BULUNAMADI"),
      "Zaman: " + new Date().toString(),
      "----------------------------------------"
    ];
    return head.concat(logLines.slice(-500)).join("\r\n");
  }

  window.addEventListener("error", function (e) {
    log("JS HATA: " + (e.message || e) + (e.filename ? " @ " + e.filename.split("/").pop() + ":" + e.lineno : ""));
  });
  window.addEventListener("unhandledrejection", function (e) {
    var r = e.reason;
    log("JS HATA (promise): " + (r && r.stack ? r.stack : r));
  });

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

  function projectStats(project) {
    var s = { lines: 0, aligned: 0, split: 0 };
    if (!project || !project.lines) return s;
    s.lines = project.lines.length;
    for (var i = 0; i < project.lines.length; i++) {
      var t = selectedTake(project.lines[i]);
      if (PS.boundsTakeForLine(project.lines[i]) || (t && t.sourceKind === "mix_split")) s.aligned++;
      if (t && t.sourceKind === "mix_split") s.split++;
    }
    return s;
  }

  /* ------------------------------------------------------------------ */
  /*  Adım kartları                                                       */
  /* ------------------------------------------------------------------ */

  function stepEl(id) { return $(id); }

  function setStepState(id, s) { stepEl(id).setAttribute("data-state", s); }
  function stepState(id) { return stepEl(id).getAttribute("data-state"); }

  function setProgress(id, fraction) {
    var bar = stepEl(id).querySelector(".progress");
    if (!bar) return;
    var fill = bar.firstElementChild;
    if (fraction === null || typeof fraction === "undefined") {
      bar.classList.add("indet");
      fill.style.width = "";
    } else {
      bar.classList.remove("indet");
      fill.style.width = Math.max(2, Math.min(100, Math.round(fraction * 100))) + "%";
    }
  }

  // kind: ok | warn | error | busy
  function showResult(id, kind, title, opts) {
    opts = opts || {};
    var box = stepEl(id).querySelector(".result");
    box.innerHTML = "";
    box.setAttribute("data-kind", kind);
    var t = document.createElement("div");
    t.className = "result-title";
    t.textContent = title;
    box.appendChild(t);
    if (opts.sub) {
      var s = document.createElement("div");
      s.className = "result-sub";
      s.textContent = opts.sub;
      box.appendChild(s);
    }
    if (opts.list && opts.list.length) {
      var ul = document.createElement("ul");
      var max = opts.listMax || 8;
      opts.list.slice(0, max).forEach(function (item) {
        var li = document.createElement("li");
        li.textContent = item;
        ul.appendChild(li);
      });
      if (opts.list.length > max) {
        var more = document.createElement("li");
        more.textContent = "… ve " + (opts.list.length - max) + " tane daha";
        ul.appendChild(more);
      }
      box.appendChild(ul);
    }
    if (opts.actions && opts.actions.length) {
      var row = document.createElement("div");
      row.className = "result-actions";
      opts.actions.forEach(function (a) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "link-btn";
        b.textContent = a.label;
        b.addEventListener("click", a.onClick);
        row.appendChild(b);
      });
      box.appendChild(row);
    }
    box.hidden = false;
  }

  function clearResult(id) {
    var box = stepEl(id).querySelector(".result");
    box.hidden = true;
    box.innerHTML = "";
  }

  function setBusyUi(busy) {
    var root = $("roleView");
    Array.prototype.forEach.call(root.querySelectorAll(".steps button, #backBtn, #sessionRefreshBtn, #mxNoProject button"), function (b) {
      b.disabled = busy;
    });
  }

  // Bir adımı çalıştırır: meşgul durumu, hata yakalama, kullanıcıya anlaşılır mesaj.
  // fn "cancel" dönerse (ör. dosya seçilmedi) adım eski haline döner.
  async function runStep(id, busyText, fn) {
    if (state.busy) { setStatus("warn", "Devam eden işlem bitmeden yenisi başlatılamaz."); return; }
    state.busy = true;
    var prev = stepState(id);
    setStepState(id, "running");
    setProgress(id, null);
    setBusyUi(true);
    setStatus("busy", busyText);
    try {
      if (state.restoring) await state.restoring;
      var outcome = await fn();
      // "cancel": kullanıcı vazgeçti; "hold": sonuç kutusunda onay bekleniyor.
      if (outcome === "cancel" || outcome === "hold") {
        setStepState(id, prev === "running" || prev === "error" ? "ready" : prev);
        if (outcome === "cancel") setStatus("idle", "İptal edildi.");
      } else if (stepState(id) === "running") {
        setStepState(id, "done");
      }
    } catch (e) {
      setStepState(id, "error");
      var msg = e && e.message ? e.message : String(e);
      showResult(id, "error", msg, { sub: e && e.hint ? e.hint : "", actions: [{ label: "Hata raporunu kopyala", onClick: copyReport }] });
      setStatus("error", msg);
      if (e && e.stack && !e.userFacing) log(e.stack);
    } finally {
      state.busy = false;
      setBusyUi(false);
      refreshGates();
      renderLines();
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

  function renderLines() {
    var panel = $("linesPanel");
    var list = $("linesList");
    var p = state.project;
    if (!p || !p.lines || !p.lines.length) { panel.classList.add("hidden"); return; }
    panel.classList.remove("hidden");
    $("linesCount").textContent = String(p.lines.length);
    if (!panel.open) { list.innerHTML = ""; return; }
    var frag = document.createDocumentFragment();
    var max = Math.min(p.lines.length, 400);
    for (var i = 0; i < max; i++) {
      var line = p.lines[i];
      var t = selectedTake(line);
      var li = document.createElement("li");
      var name = document.createElement("span");
      name.className = "ln-name";
      name.textContent = line.originalName || line.lineId;
      name.title = line.originalName || "";
      var meta = document.createElement("span");
      meta.className = "ln-meta";
      var tag = document.createElement("span");
      tag.className = "tag";
      if (t && t.sourceKind === "mix_split") {
        tag.className += " ok"; tag.textContent = "bölündü";
        meta.textContent = (t.duration || 0).toFixed(1) + " sn";
      } else if (hasBounds(t)) {
        tag.className += " busy"; tag.textContent = "kayıt";
        meta.textContent = fmtSec(t.mixStart) + " · " + (t.mixEnd - t.mixStart).toFixed(1) + " sn";
      } else {
        tag.className += " warn"; tag.textContent = "kayıt yok";
        meta.textContent = typeof line.originalDuration === "number" ? line.originalDuration.toFixed(1) + " sn" : "";
      }
      li.appendChild(name);
      li.appendChild(meta);
      li.appendChild(tag);
      frag.appendChild(li);
    }
    if (p.lines.length > max) {
      var more = document.createElement("li");
      more.className = "more";
      more.textContent = "İlk " + max + " replik gösteriliyor.";
      frag.appendChild(more);
    }
    list.innerHTML = "";
    list.appendChild(frag);
  }

  $("linesPanel").addEventListener("toggle", renderLines);

  /* ------------------------------------------------------------------ */
  /*  Session takibi                                                      */
  /* ------------------------------------------------------------------ */

  function renderSession(info, errorMessage) {
    var bar = $("sessionBar");
    var name = $("sessionName");
    if (!info) {
      bar.setAttribute("data-state", "missing");
      name.textContent = errorMessage || "Açık multitrack session yok.";
      name.title = "";
      return;
    }
    bar.setAttribute("data-state", "ok");
    name.textContent = info.name + (info.dirty ? "  •" : "");
    name.title = info.path || "";
  }

  // Panelin çalıştığı session'ı okur: kullanıcı Audition'da başka bir session'a geçtiyse
  // (ya da takip edilen kapandıysa) ona geçer ve o session'ın projesini (varsa) yükler.
  // Aktif belge WAV ise (clip'e çift tıklanmış) takip edilen session'da kalınır.
  async function refreshSession() {
    var r = await AU.getSessionInfo(state.sessionPath, true);
    if (!r.ok) {
      state.sessionInfo = null;
      renderSession(null, r.message);
      return null;
    }
    var info = r.extra || {};
    var changed = normPath(info.path) !== normPath(state.sessionPath);
    state.sessionInfo = info;
    state.sessionPath = info.path || "";
    renderSession(info);
    if (changed) onSessionChanged(info);
    return info;
  }

  async function requireSession() {
    var info = await refreshSession();
    if (!info) {
      var r = await AU.getSessionInfo(state.sessionPath);
      throw userError(r.message || "Audition'da açık bir multitrack session yok.", r.code);
    }
    if (!info.path) throw userError("Session henüz diske kaydedilmemiş. Audition'da File > Save As ile bir kez kaydet.", "UNSAVED");
    return info;
  }

  function resetStepResults() {
    ["voStep1", "voStep2", "voStep3", "mxStep1", "mxStep2", "mxStep3"].forEach(function (id) {
      clearResult(id);
      if (stepState(id) === "error") setStepState(id, "ready");
    });
    state.lastPackage = null;
    state.lastExport = null;
    $("voFixPanel").classList.add("hidden");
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
      exportPresetId: loadPrefs().mxPreset || "game_wav_48k_24_mono"
    });
    PS.saveProject(project);
    log("Proje session'daki " + project.lines.length + " orijinalden yeniden kuruldu: " + info.path);
    return project;
  }

  function showVoiceRebuilt(project) {
    showResult("voStep1", "ok", "Session'daki " + project.lines.length + " orijinalden proje kuruldu", {
      sub: "Yeniden dizmeye gerek yok. Kaldığın yerden devam: kaydını al ve eşle."
    });
  }

  function onSessionChanged(info) {
    resetStepResults();
    state.project = null;
    var projectPath = PS.findSessionProject(info.path);
    if (projectPath) {
      try {
        state.project = PS.loadProjectFromPath(projectPath);
        log("Session projesi yüklendi: " + projectPath);
      } catch (e) {
        log("Session projesi okunamadı: " + e.message);
      }
    }
    var s = projectStats(state.project);
    if (state.role === "voice" && state.project) {
      showResult("voStep1", "ok", "Bu session'ın projesi yüklendi · " + s.lines + " replik");
      if (s.aligned) showResult("voStep2", "ok", s.aligned + "/" + s.lines + " replik eşlenmiş", { sub: "Yeni kayıt aldıysan tekrar eşle." });
    }
    if (state.role === "voice" && !state.project) {
      state.restoring = rebuildVoiceProject(info).then(function (project) {
        if (project && !state.project && normPath(state.sessionPath) === normPath(info.path)) {
          state.project = project;
          showVoiceRebuilt(project);
          refreshGates();
          renderLines();
          if (!state.busy) setStatus("ok", info.name + " · " + nextStepHint());
        }
      }, function (e) { log("Session'dan proje kurulamadı: " + (e && e.message ? e.message : e)); }).then(function () { state.restoring = null; });
    }
    if (state.role === "mixer" && state.project) {
      showResult("mxStep1", "ok", "Açık session'ın projesi yüklendi · " + s.lines + " replik", { sub: state.project.projectRootPath });
      if (s.split) showResult("mxStep2", "ok", s.split + " parça bölünmüş", { sub: "Mixi değiştirdiysen tekrar mixdown al." });
    }
    if (!state.busy) setStatus("idle", info.name + " · " + nextStepHint());
    refreshGates();
    renderLines();
  }

  // Audition'da session açılınca/değişince panel kendisi algılar (↻'ye basmak gerekmez).
  setInterval(function () {
    if (!state.role || state.busy || state.polling || !document.body.classList.contains("auth-ok")) return;
    state.polling = true;
    refreshSession().then(null, function () {}).then(function () { state.polling = false; });
  }, 4000);

  $("sessionRefreshBtn").addEventListener("click", function () {
    if (state.busy) return;
    refreshSession().then(function (info) {
      setStatus(info ? "idle" : "warn", info ? ("Session: " + info.name) : "Açık multitrack session yok.");
    });
  });

  /* ------------------------------------------------------------------ */
  /*  Rol değişimi                                                        */
  /* ------------------------------------------------------------------ */

  function enterRole(role) {
    state.role = role;
    state.sessionPath = "";
    state.project = null;
    $("roleChooser").classList.add("hidden");
    $("roleView").classList.remove("hidden");
    $("voiceSteps").classList.toggle("hidden", role !== "voice");
    $("mixerSteps").classList.toggle("hidden", role !== "mixer");
    $("roleLabel").textContent = role === "voice" ? "Seslendiren" : "Mixçi";
    resetStepResults();
    refreshGates();
    renderLines();
    savePref("role", role);
    setStatus("busy", "Session okunuyor…");
    refreshSession().then(function (info) {
      if (!info) { setStatus("warn", "Audition'da bir multitrack session aç ya da oluştur; panel kendisi algılar."); return; }
      return Promise.resolve(state.restoring).then(function () { setStatus("idle", nextStepHint()); });
    });
  }

  // Kullanıcının kaldığı yere göre bir sonraki adımı söyler.
  function nextStepHint() {
    var s = projectStats(state.project);
    if (state.role === "voice") {
      if (!state.project) return "Hazır. Adım 1: orijinalleri diz.";
      if (!s.aligned) return "Proje yüklendi. Kaydını al, sonra Adım 2: kayıtları eşle.";
      return "Kaldığın yerden: " + s.aligned + "/" + s.lines + " replik eşli. Yeni kayıt aldıysan tekrar eşle; bitince Adım 3.";
    }
    if (!state.project) return "Hazır. Adım 1: seslendirmenin gönderdiği zip'i aç.";
    if (!s.split) return "Proje yüklendi. Mixini yap, sonra Adım 2: mixdown al ve böl.";
    return "Kaldığın yerden: " + s.split + " parça bölünmüş. Adım 3: export et.";
  }

  function leaveRole() {
    if (state.busy) return;
    state.role = null;
    $("roleView").classList.add("hidden");
    $("roleChooser").classList.remove("hidden");
    $("linesPanel").classList.add("hidden");
    savePref("role", "");
    setStatus("idle", "Hazır");
  }

  $("roleVoiceBtn").addEventListener("click", function () { enterRole("voice"); });
  $("roleMixerBtn").addEventListener("click", function () { enterRole("mixer"); });
  $("backBtn").addEventListener("click", leaveRole);

  /* ================================================================== */
  /*  SESLENDİREN                                                         */
  /* ================================================================== */

  $("voFolderBtn").addEventListener("click", function () {
    PS.pickFolderDialog("Orijinal ses klasörünü seç", $("voFolderInput").value.trim()).then(function (p) {
      if (p) { $("voFolderInput").value = p; savePref("voFolder", p); }
    });
  });

  // ADIM 1: orijinalleri ORIGINAL_REF track'ine diz
  $("voPlaceBtn").addEventListener("click", function () {
    runStep("voStep1", "Orijinaller hazırlanıyor…", async function () {
      var info = await requireSession();
      var folder = $("voFolderInput").value.trim();
      if (!folder) {
        folder = await PS.pickFolderDialog("Orijinal ses klasörünü seç", "");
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
          showResult("voStep1", "ok", "Orijinaller bu session'da zaten dizili · " + state.project.lines.length + " replik", { sub: "Proje yüklendi. Adım 2'ye geç." });
          setStatus("ok", "Proje yüklendi.");
          return;
        }
        var rebuilt = await rebuildVoiceProject(info);
        if (rebuilt) {
          state.project = rebuilt;
          showVoiceRebuilt(rebuilt);
          setStatus("ok", "Proje session'daki orijinallerden kuruldu. Adım 2'ye geç.");
          return;
        }
        throw userError("Session'ın ORIGINAL_REF track'inde zaten " + origTrack.clipCount + " clip var ama okunamadı. Audition'ı yeniden başlatıp tekrar dene.", "TRACK_NOT_EMPTY");
      }

      var sessionDir = dirName(info.path);
      var sessionName = baseName(info.path).replace(/\.sesx$/i, "");
      var project = await PS.buildProjectFromFolder(folder, {
        projectRootPath: sessionDir,
        projectName: sessionName,
        gapSeconds: gap,
        exportPresetId: loadPrefs().mxPreset || "game_wav_48k_24_mono",
        extensionDir: extensionDir()
      }, function (msg, done, total) {
        if (total) { setProgress("voStep1", 0.05 + 0.35 * done / total); $("statusText").textContent = "Süreler okunuyor " + done + "/" + total; }
      });
      var unreadable = project.lines.filter(function (l) { return typeof l.originalDuration !== "number"; }).map(function (l) { return l.originalName; });
      if (unreadable.length) {
        var e = userError(unreadable.length + " dosyanın süresi okunamadı; bu dosyalar bozuk ya da desteklenmeyen biçimde.");
        e.hint = unreadable.slice(0, 6).join(", ") + (unreadable.length > 6 ? " …" : "") + " — bunları klasörden çıkar ya da WAV'a çevir.";
        throw e;
      }

      var payload = PS.buildPlacementPayload(project, { sourceMode: "original_only" });
      payload.sessionPath = info.path;
      payload.refuseIfTrackHasClips = ORIGINAL_TRACK;
      if (!payload.placeableClips) throw userError("Klasördeki seslere erişilemedi.");
      setProgress("voStep1", null);
      setStatus("busy", "Audition'a diziliyor: " + payload.placeableClips + " orijinal…");
      var r = await AU.placeClips(payload);
      var placed = r.extra && typeof r.extra.placed === "number" ? r.extra.placed : 0;
      if (!r.ok && !placed) throw userError(r.message.split("\n")[0], r.code);

      PS.saveProject(project);
      state.project = project;
      await refreshSession();
      var failures = r.ok ? [] : r.message.split("\n").slice(1).map(function (s) { return s.trim(); }).filter(Boolean);
      if (r.ok) {
        showResult("voStep1", "ok", placed + " orijinal dizildi", { sub: gap + " sn aralıkla. Şimdi her orijinalin altına, 2. track'e kaydını al." });
        setStatus("ok", "Orijinaller dizildi. Kaydını al, sonra Adım 2.");
      } else {
        showResult("voStep1", "warn", placed + " orijinal dizildi, " + (r.extra.failed || 0) + " dosya dizilemedi", { list: failures });
        setStatus("warn", "Bazı orijinaller dizilemedi.");
      }
    });
  });

  function clipLabel(c, i) {
    return "#" + (i + 1) + "  " + fmtSec(c.startSeconds) + " · " + c.durationSeconds.toFixed(1) + " sn";
  }

  // Eşlemeyi elle düzeltme listesi: her replik için kayıt seçimi.
  function renderFixList() {
    var box = $("voFixList");
    box.innerHTML = "";
    var p = state.project;
    var clips = state.recClips || [];
    if (!p || !clips.length) { $("voFixPanel").classList.add("hidden"); return; }
    $("voFixPanel").classList.remove("hidden");
    var frag = document.createDocumentFragment();
    p.lines.forEach(function (line) {
      var t = selectedTake(line);
      var row = document.createElement("div");
      row.className = "fixrow" + (hasBounds(t) ? "" : " unmatched");
      var nm = document.createElement("span");
      nm.className = "fixrow-name";
      nm.textContent = line.originalName || line.lineId;
      nm.title = line.originalName || "";
      var sel = document.createElement("select");
      sel.className = "select";
      var none = document.createElement("option");
      none.value = "";
      none.textContent = "— kayıt yok —";
      sel.appendChild(none);
      clips.forEach(function (c, i) {
        var o = document.createElement("option");
        o.value = String(i);
        o.textContent = clipLabel(c, i);
        if (hasBounds(t) && Math.abs(c.startSeconds - t.mixStart) < 0.002) o.selected = true;
        sel.appendChild(o);
      });
      sel.addEventListener("change", function () {
        try {
          if (sel.value === "") {
            line.takes = (line.takes || []).filter(function (tk) { return tk.sourceKind !== "live_recording"; });
            line.selectedTakeId = null;
            PS.saveProject(p);
          } else {
            PS.setLiveTakeForLine(p, line.lineId, clips[Number(sel.value)]);
          }
          row.classList.toggle("unmatched", sel.value === "");
          var s = projectStats(p);
          showResult("voStep2", s.aligned === s.lines ? "ok" : "warn", s.aligned + "/" + s.lines + " replik eşlendi", { sub: "Elle düzeltildi." });
          log("Elle eşleme: " + (line.originalName || line.lineId) + " <- " + (sel.value === "" ? "yok" : clipLabel(clips[Number(sel.value)], Number(sel.value))));
          refreshGates();
          renderLines();
        } catch (e) { setStatus("error", "Eşleme değiştirilemedi: " + e.message); }
      });
      row.appendChild(nm);
      row.appendChild(sel);
      frag.appendChild(row);
    });
    box.appendChild(frag);
  }

  // ADIM 2: 2. track'teki kayıtları orijinallere eşle
  $("voAlignBtn").addEventListener("click", function () {
    runStep("voStep2", "Kayıtlar okunuyor…", async function () {
      var info = await requireSession();
      if (!state.project) throw userError("Önce Adım 1: orijinalleri diz.");
      var recs = await AU.readTakeClips({ sessionPath: info.path, auto: true });
      if (!recs.ok) throw userError(recs.code === "NO_TRACK" ? "Kayıt track'i yok. Kaydını orijinallerin altına, 2. track'e al." : recs.message, recs.code);
      var clips = (recs.extra.clips || []).slice().sort(function (a, b) { return a.startSeconds - b.startSeconds; });
      if (!clips.length || recs.extra.trackName === ORIGINAL_TRACK) throw userError("Henüz kayıt yok. Her orijinalin altına, 2. track'e kaydını al ve tekrar dene.");
      var origs = await AU.readTakeClips({ sessionPath: info.path, trackName: ORIGINAL_TRACK });
      var originalClips = (origs.ok && origs.extra.trackName === ORIGINAL_TRACK) ? origs.extra.clips : [];

      var mode = $("voAlignMode").value;
      var res = PS.alignTakesFromLiveClips(state.project, clips, { mode: mode, originalClips: originalClips });
      state.recClips = clips;
      state.lastPackage = null;
      renderFixList();

      var list = [];
      var unmatched = state.project.lines.filter(function (l) { return !hasBounds(selectedTake(l)); }).map(function (l) { return "Kaydı yok: " + l.originalName; });
      list = list.concat(unmatched);
      (res.merged || []).forEach(function (m) { list.push("Birleştirildi: " + m); });
      if (res.extraClips > 0) list.push(res.extraClips + " kayıt hiçbir repliğe bağlanmadı");
      var kind = res.unmatched ? "warn" : "ok";
      showResult("voStep2", kind, res.attached + "/" + res.totalLines + " replik eşlendi", {
        sub: "Track " + (recs.extra.trackIndex + 1) + " ('" + recs.extra.trackName + "') · " + clips.length + " kayıt" + (res.unmatched ? " · Yanlışsa aşağıdan elle düzelt." : ""),
        list: list,
        listMax: 10
      });
      if (res.unmatched) $("voFixPanel").open = true;
      setStatus(kind, res.unmatched ? (res.unmatched + " replik kayıtsız. Kaydını al ya da elle düzelt.") : "Tüm replikler eşlendi. Adım 3: mixçiye gönder.");
    });
  });

  $("voAlignMode").addEventListener("change", function () { savePref("alignMode", $("voAlignMode").value); });

  // ADIM 3: session kaydet -> Audition'la tüm medyayı kopyala -> zip
  function packageForMixer() {
    runStep("voStep3", "Session kaydediliyor…", async function () {
      var info = await requireSession();
      var s = projectStats(state.project);
      if (!state.project || !s.aligned) throw userError("Önce Adım 2: kayıtları eşle.");

      var saved = await AU.saveSession(info.path);
      if (!saved.ok) throw userError(saved.message, saved.code);
      PS.saveProject(state.project);

      // Paket = session'ın kullandığı sesler. Önce boyutu ve disk alanını kontrol et.
      var media = PS.sessionMediaSummary(info.path);
      var need = media.totalBytes * 2 + 300 * 1048576; // kopya + zip + pay
      var free = await PS.freeDiskBytes(info.path);
      if (free !== null && free < need) {
        throw userError("Diskte yer yok: paket için ~" + fmtSize(need) + " gerekiyor, boş alan " + fmtSize(free) + ". Yer açıp tekrar dene.", "NO_SPACE");
      }
      var bigKey = normPath(info.path) + "|" + media.totalBytes;
      if (media.totalBytes > BIG_PACKAGE_BYTES && state.bigPackageOk !== bigKey) {
        showResult("voStep3", "warn", "Paket çok büyük olacak: ~" + fmtSize(media.totalBytes), {
          sub: "Session " + media.count + " ses dosyası kullanıyor. En büyükleri aşağıda; gereksiz bir dosya varsa session'dan çıkar.",
          list: media.largest.map(function (f) { return fmtSize(f.size) + " · " + f.path; }),
          actions: [{ label: "Yine de paketle", onClick: function () { state.bigPackageOk = bigKey; packageForMixer(); } }]
        });
        setStatus("warn", "Paket ~" + fmtSize(media.totalBytes) + " olacak. Onaylarsan devam ederim.");
        return "hold";
      }

      var stage = PS.preparePackage(state.project, info.path);
      setStatus("busy", "Audition session'ı tüm sesleriyle kopyalıyor…");
      setProgress("voStep3", 0.2);
      var exp = await AU.exportSessionCopy(info.path, stage.sesxTarget);
      if (!exp.ok) {
        try { PS.removeTreeSync(stage.stagingDir); } catch (eRm) {}
        throw userError(exp.message, exp.code);
      }
      setProgress("voStep3", 0.55);
      var res = await PS.finalizePackageAsync(state.project, stage, {
        onProgress: function (p) { if (p.phase === "zip") { setStatus("busy", "Zip hazırlanıyor…"); setProgress("voStep3", 0.7); } }
      });
      state.lastPackage = res;
      var pruned = PS.prunePackageZips(res.zipPath);
      var warnings = [];
      if (s.aligned < s.lines) warnings.push((s.lines - s.aligned) + " replik kayıtsız gidiyor");
      res.missingOriginals.forEach(function (n) { warnings.push("Orijinal bulunamadı: " + n); });
      res.missingMedia.forEach(function (n) { warnings.push("Session'da eksik ses: " + n); });
      media.missing.slice(0, 5).forEach(function (n) { warnings.push("Diskte bulunamayan (offline) ses: " + n); });
      showResult("voStep3", warnings.length ? "warn" : "ok", "Paket hazır · " + fmtSize(res.sizeBytes), {
        sub: baseName(res.zipPath) + " · " + res.lineCount + " replik · " + res.mediaCount + " ses dosyası" +
          (pruned ? " · önceki paket silindi" : ""),
        list: warnings,
        actions: [
          { label: "Klasörde göster", onClick: function () { PS.revealFile(res.zipPath); } },
          { label: "Yolu kopyala", onClick: function () { copyText(res.zipPath.replace(/\//g, "\\")); setStatus("ok", "Zip yolu kopyalandı."); } }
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
    if (!state.role || state.busy) return;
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
    var sel = $("mxPreset");
    sel.innerHTML = "";
    var groups = {};
    var order = [];
    PS.getAllExportPresets().forEach(function (p) {
      if (!groups[p.category]) { groups[p.category] = document.createElement("optgroup"); groups[p.category].label = p.category; order.push(p.category); }
      var o = document.createElement("option");
      o.value = p.id;
      o.textContent = p.name;
      groups[p.category].appendChild(o);
    });
    order.forEach(function (c) { sel.appendChild(groups[c]); });
    var prefs = loadPrefs();
    if (prefs.mxPreset) sel.value = prefs.mxPreset;
    if (!sel.value) sel.value = "game_wav_48k_24_mono";
  }

  $("mxPreset").addEventListener("change", function () { savePref("mxPreset", $("mxPreset").value); state.lastExport = null; refreshGates(); });
  $("mxLevelMatch").addEventListener("change", function () { savePref("levelMatch", $("mxLevelMatch").checked); });
  $("mxOutInput").addEventListener("change", function () { savePref("mxOut", $("mxOutInput").value.trim()); });
  $("mxOutBtn").addEventListener("click", function () {
    var initial = $("mxOutInput").value.trim() || (state.project ? state.project.projectRootPath : "");
    PS.pickFolderDialog("Export klasörünü seç", initial).then(function (p) {
      if (p) { $("mxOutInput").value = p; savePref("mxOut", p); }
    });
  });

  // ADIM 1: paketi aç (zip/klasör/.sesx) ve session'ı Audition'da aç
  $("mxOpenBtn").addEventListener("click", function () {
    runStep("mxStep1", "Paket seçiliyor…", async function () {
      var prefs = loadPrefs();
      var picked = await PS.pickFileDialog("Seslendirmenden gelen paketi seç",
        "Odium paketi (*.zip)|*.zip|Audition session (*.sesx)|*.sesx|Proje dosyası (project.json)|project.json|Tüm dosyalar|*.*", prefs.mxLastDir || "");
      if (!picked) return "cancel";
      savePref("mxLastDir", dirName(picked));
      setStatus("busy", /\.zip$/i.test(picked) ? "Zip açılıyor…" : "Paket okunuyor…");
      var pkg = await PS.openPackageAsync(picked);
      var project = PS.loadProjectFromPath(pkg.projectJsonPath);
      state.project = project;
      state.lastExport = null;

      if (pkg.sesxPath) {
        setStatus("busy", "Session Audition'da açılıyor…");
        var opened = await AU.openSession(pkg.sesxPath);
        if (!opened.ok) throw userError("Session açılamadı: " + opened.message, opened.code);
        state.sessionPath = (opened.extra && opened.extra.path) || pkg.sesxPath;
        state.sessionInfo = opened.extra || null;
        renderSession(opened.extra);
      }

      var s = projectStats(project);
      var list = [];
      if (!pkg.sesxPath) list.push("Pakette .sesx yok; session'ı Audition'da elle aç.");
      if (s.aligned < s.lines) list.push((s.lines - s.aligned) + " replikte kayıt yok (seslendiren eşlememiş).");
      showResult("mxStep1", list.length ? "warn" : "ok", "Paket açıldı · " + s.lines + " replik", {
        sub: pkg.root,
        list: list,
        actions: [{ label: "Klasörü aç", onClick: function () { PS.revealFolder(pkg.root); } }]
      });
      if (!s.aligned) throw userError("Bu pakette eşlenmiş kayıt yok. Seslendirmenden 'Kayıtları eşle' adımını yapıp paketi yeniden göndermesini iste.", "NO_BOUNDS");
      setStatus("ok", "Paket açıldı. Mixini yap, sonra Adım 2.");
    });
  });

  // ADIM 1 (alternatif): paket yok; session'daki track 1 (orijinal) + track 2 (kayıt) okunur
  $("mxFromSessionBtn").addEventListener("click", function () {
    runStep("mxStep1", "Session okunuyor…", async function () {
      var info = await requireSession();
      if (PS.findSessionProject(info.path)) {
        throw userError("Bu session'ın zaten bir Odium projesi var (" + info.name + "). Paketsiz akış yalnızca projesi olmayan session'lar içindir; doğrudan Adım 2'ye geçebilirsin.", "HAS_PROJECT");
      }
      var origIdx = Math.max(0, (parseInt($("mxOrigTrack").value, 10) || 1) - 1);
      var recIdx = Math.max(0, (parseInt($("mxRecTrack").value, 10) || 2) - 1);
      if (origIdx === recIdx) throw userError("Orijinal ve kayıt track'i aynı olamaz.");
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
      showResult("mxStep1", (mi.warnings && mi.warnings.length) ? "warn" : "ok", mi.matchedLines + " replik eşlendi", {
        sub: "Track " + (origIdx + 1) + " ('" + t1.extra.trackName + "'): " + mi.originals + " orijinal · Track " + (recIdx + 1) + ": " + mi.recordings + " kayıt",
        list: mi.warnings || []
      });
      $("mxNoProject").open = false;
      setStatus("ok", "Eşlendi. Mixini yap, sonra Adım 2.");
    });
  });

  async function splitWith(mixPath) {
    var levelMatch = $("mxLevelMatch").checked;
    setStatus("busy", "Mixdown repliklere bölünüyor…");
    var res = await PS.splitMixAsync(state.project, mixPath, {
      levelMatch: levelMatch,
      extensionDir: extensionDir(),
      onProgress: function (p) {
        if (p.phase === "measure") $("statusText").textContent = "Orijinal düzeyleri ölçülüyor " + p.completed + "/" + p.total;
        if (p.phase === "split") { setProgress("mxStep2", 0.35 + 0.65 * p.completed / p.total); $("statusText").textContent = "Bölünüyor " + p.completed + "/" + p.total; }
      }
    });
    state.lastExport = null;
    var list = [];
    res.failed.forEach(function (f) { list.push("Hata: " + f); });
    res.silent.forEach(function (n) { list.push("Sessiz parça: " + n); });
    res.skipped.forEach(function (n) { list.push("Kaydı yok, atlandı: " + n); });
    res.warnings.forEach(function (w) { list.push(w); });
    if (res.silent.length && res.silent.length === res.split) {
      throw userError("Mixdown'daki tüm parçalar sessiz. Kayıt track'i mute olabilir; mute'u kapatıp tekrar dene.", "ALL_SILENT");
    }
    var kind = res.failed.length ? "error" : (list.length ? "warn" : "ok");
    showResult("mxStep2", kind, res.split + " parça hazır" + (levelMatch ? " · " + res.leveled + "'i orijinal düzeye çekildi" : ""), {
      sub: "Mixdown: " + baseName(mixPath) + (res.mixDuration ? " (" + fmtSec(res.mixDuration) + ")" : ""),
      list: list,
      listMax: 10
    });
    if (res.failed.length) setStepState("mxStep2", "error");
    setStatus(kind === "error" ? "error" : kind, res.failed.length ? (res.failed.length + " parça bölünemedi.") : "Bölündü. Adım 3: export et.");
  }

  // ADIM 2: Audition mixdown (orijinal track susturulur) -> böl
  $("mxMixdownBtn").addEventListener("click", function () {
    runStep("mxStep2", "Audition mixdown hazırlıyor…", async function () {
      var info = await requireSession();
      if (!state.project) throw userError("Önce Adım 1: paketi aç.");
      if (!projectStats(state.project).aligned) throw userError("Bu projede eşlenmiş kayıt yok; bölünecek bir şey yok.", "NO_BOUNDS");
      var muteName = state.project.originalTrackName || ORIGINAL_TRACK;
      var started = await AU.mixdownStart(info.path, [muteName]);
      if (!started.ok) throw userError(started.code === "MIXDOWN_DISABLED" ? "Audition mixdown'u başlatmadı. Session'da ses olduğundan ve oynatmanın durduğundan emin ol." : started.message, started.code);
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
            throw userError("Audition 5 dakikadır mixdown üretmedi. Session'da duyulabilir kayıt olduğundan emin ol ya da 'Kendi mixdown dosyamı seçeceğim' ile devam et.", "MIXDOWN_TIMEOUT");
          }
          $("statusText").textContent = "Audition mixdown hazırlıyor… " + Math.round((Date.now() - t0) / 1000) + " sn";
          await wait(500);
        }
        if (!ready) throw userError("Audition mixdown'u zamanında bitiremedi.");
        var outPath = state.project.projectRootPath.replace(/\/+$/, "") + "/Audio/Mix/mixdown_" + stampForFile() + ".wav";
        setStatus("busy", "Mixdown diske yazılıyor…");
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

  function stampForFile() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "_" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  // ADIM 2 (alternatif): mixçinin kendi aldığı mixdown dosyası
  $("mxOwnMixBtn").addEventListener("click", function () {
    runStep("mxStep2", "Mixdown dosyası seçiliyor…", async function () {
      if (!state.project) throw userError("Önce Adım 1: paketi aç.");
      var picked = await PS.pickFileDialog("Mixdown dosyasını seç (session'ın başından sonuna, tek dosya)",
        "Ses dosyaları|*.wav;*.aif;*.aiff;*.flac;*.mp3;*.ogg;*.m4a|Tüm dosyalar|*.*", state.project.projectRootPath);
      if (!picked) return "cancel";
      setProgress("mxStep2", 0.2);
      await splitWith(picked);
    });
  });

  // ADIM 3: orijinal isimlerle export
  $("mxExportBtn").addEventListener("click", function () {
    runStep("mxStep3", "Export ediliyor…", async function () {
      if (!state.project) throw userError("Önce Adım 1: paketi aç.");
      var outDir = $("mxOutInput").value.trim();
      var res = await PS.exportLinesAsync(state.project, {
        presetId: $("mxPreset").value,
        outDir: outDir,
        extensionDir: extensionDir(),
        onProgress: function (p) { setProgress("mxStep3", p.completed / Math.max(1, p.total)); $("statusText").textContent = "Export " + p.completed + "/" + p.total; }
      });
      state.lastExport = res;
      var list = [];
      res.failed.forEach(function (f) { list.push("Hata: " + f); });
      res.missing.forEach(function (m) { list.push("Kaynak yok: " + m); });
      res.skipped.forEach(function (s) { list.push(s.name + " — " + s.reason); });
      if (!res.exported) throw userError("Hiç dosya export edilmedi. Önce Adım 2: mixdown al ve böl.");
      var kind = res.failed.length || res.missing.length ? "error" : (res.skipped.length ? "warn" : "ok");
      showResult("mxStep3", kind, res.exported + " dosya export edildi", {
        sub: res.exportDir + " · " + res.preset,
        list: list,
        listMax: 10,
        actions: [{ label: "Klasörü aç", onClick: function () { PS.revealFolder(res.exportDir); } }]
      });
      if (kind === "error") setStepState("mxStep3", "error");
      PS.revealFolder(res.exportDir);
      setStatus(kind === "error" ? "error" : kind, kind === "ok" ? "Teslime hazır. Dosyalar orijinal isimleriyle." : "Export bitti, uyarılara bak.");
    });
  });

  /* ================================================================== */
  /*  Gelişmiş (↑↑↓↓←→←→ B A), hata raporu                               */
  /* ================================================================== */

  function copyReport() {
    var ok = copyText(errorReport());
    setStatus(ok ? "ok" : "warn", ok ? "Hata raporu panoya kopyalandı. Destek için yapıştırıp gönder." : "Kopyalanamadı; Gelişmiş panelindeki log'u kullan.");
  }
  $("copyReportBtn").addEventListener("click", copyReport);

  (function setupKonami() {
    var seq = ["arrowup", "arrowup", "arrowdown", "arrowdown", "arrowleft", "arrowright", "arrowleft", "arrowright", "b", "a"];
    var pos = 0;
    document.addEventListener("keydown", function (e) {
      var k = String(e.key || "").toLowerCase();
      if (k === seq[pos]) {
        pos++;
        if (pos === seq.length) {
          pos = 0;
          var panel = $("advancedPanel");
          panel.classList.toggle("hidden");
          flushLog();
        }
      } else {
        pos = (k === seq[0]) ? 1 : 0;
      }
    });
  })();

  $("advProbeBtn").addEventListener("click", function () {
    AU.probeApi().then(function (r) { log("--- Audition API ---\n" + r.message); flushLog(); setStatus(r.ok ? "ok" : "error", r.ok ? "API taraması log'da." : r.message); });
  });
  $("advFfmpegBtn").addEventListener("click", function () {
    var p = PS.resolveFfmpegPath({ refresh: true, extensionDir: extensionDir() });
    log("Eklenti klasörü: " + extensionDir());
    setStatus(p ? "ok" : "error", p ? ("FFmpeg: " + p) : "FFmpeg bulunamadı. Kurulumu yeniden çalıştır.");
    flushLog();
  });
  $("advOpenRootBtn").addEventListener("click", function () {
    if (state.project && state.project.projectRootPath) PS.revealFolder(state.project.projectRootPath);
    else setStatus("warn", "Yüklü proje yok.");
  });
  $("advHealthBtn").addEventListener("click", function () {
    if (!state.project) { setStatus("warn", "Yüklü proje yok."); return; }
    try {
      var s = projectStats(state.project);
      log("Sağlık: " + s.lines + " replik, " + s.aligned + " kayıtlı, " + s.split + " bölünmüş. Kök: " + state.project.projectRootPath);
      state.project.lines.forEach(function (l) {
        var t = selectedTake(l);
        log("  " + l.lineId + "  " + l.originalName + "  " + (t ? (t.sourceKind + " " + (hasBounds(t) ? fmtSec(t.mixStart) + "-" + fmtSec(t.mixEnd) : "") + (t.fileAbsolutePath ? " " + t.fileAbsolutePath : "")) : "kayıt yok"));
      });
      flushLog();
      setStatus("ok", "Sağlık raporu log'da.");
    } catch (e) { setStatus("error", e.message); }
  });

  /* ================================================================== */
  /*  Uzaktan güncelleme                                                  */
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
    try { nodeReq()("child_process").spawn("cmd", ["/c", "start", "", u], { detached: true }); } catch (e2) {}
  }

  function downloadFile(url, dest, cb, depth) {
    try {
      var req = nodeReq();
      var fs = req("fs");
      var mod = url.indexOf("https") === 0 ? req("https") : req("http");
      var file = fs.createWriteStream(dest);
      mod.get(url, { headers: { "User-Agent": "OdiumAuditionPlugin" } }, function (res) {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          file.close();
          try { fs.unlinkSync(dest); } catch (e) {}
          if ((depth || 0) > 5) { cb(new Error("Çok fazla yönlendirme")); return; }
          downloadFile(res.headers.location, dest, cb, (depth || 0) + 1);
          return;
        }
        if (res.statusCode !== 200) { file.close(); cb(new Error("HTTP " + res.statusCode)); return; }
        res.pipe(file);
        file.on("finish", function () { file.close(function () { cb(null); }); });
      }).on("error", function (e) { try { fs.unlinkSync(dest); } catch (ig) {} cb(e); });
    } catch (e) { cb(e); }
  }

  function onUpdateManifest(m) {
    if (m && m.content && m.encoding === "base64") {
      try {
        var bin = atob(String(m.content).replace(/\s/g, ""));
        var txt;
        try { txt = decodeURIComponent(escape(bin)); } catch (eU) { txt = bin; }
        m = JSON.parse(txt);
      } catch (eB) { return; }
    }
    if (!m || !m.version) return;
    if (cmpVer(m.version, CURRENT_VERSION) > 0) {
      state.update = m;
      $("updateBtn").textContent = "Güncelle v" + m.version;
      $("updateBtn").classList.remove("hidden");
      $("loginUpdateBtn").textContent = "Yeni sürüm var: v" + m.version + " — güncelle";
      $("loginUpdateBtn").classList.remove("hidden");
      log("Yeni sürüm: v" + m.version + (m.notes ? " — " + m.notes : ""));
    } else {
      log("Güncelleme kontrolü: en güncel sürüm (v" + CURRENT_VERSION + ").");
    }
  }

  function checkForUpdate() {
    var url = UPDATE_MANIFEST_URL + "&_=" + Date.now();
    if (typeof fetch === "function") {
      fetch(url, { cache: "no-store" }).then(function (r) { return r.json(); }).then(onUpdateManifest).catch(function () { checkForUpdateNode(url); });
    } else {
      checkForUpdateNode(url);
    }
  }

  function checkForUpdateNode(url) {
    try {
      var mod = nodeReq()("https");
      mod.get(url, { headers: { "User-Agent": "OdiumAuditionPlugin" } }, function (res) {
        var d = "";
        res.on("data", function (c) { d += c; });
        res.on("end", function () { try { onUpdateManifest(JSON.parse(d)); } catch (e) {} });
      }).on("error", function () {});
    } catch (e) {}
  }

  function runUpdate(btn) {
    var m = state.update;
    if (!m) { checkForUpdate(); return; }
    var su = m.setupUrl || m.url || "";
    if (!su) return;
    if (!/\.exe(\?|$)/i.test(su)) { openUrl(su); return; }
    btn.disabled = true;
    btn.textContent = "İndiriliyor…";
    setStatus("busy", "Güncelleme indiriliyor…");
    try {
      var req = nodeReq();
      var dest = req("path").join(req("os").tmpdir(), "OdiumAuditionPluginSetup_" + Date.now() + ".exe");
      downloadFile(su, dest, function (err) {
        if (err) {
          btn.disabled = false;
          btn.textContent = "Güncelle";
          setStatus("warn", "İndirilemedi (" + err.message + "); tarayıcıda açılıyor.");
          openUrl(su);
          return;
        }
        setStatus("ok", "Kurulum açıldı. Çalışmanı kaydet, Audition'ı kapat ve kurulumu bitir; sonra Audition'ı yeniden aç.");
        btn.textContent = "Kurulum açıldı";
        try { req("child_process").spawn(dest, [], { detached: true, stdio: "ignore" }).unref(); } catch (e) { openUrl(dest); }
      });
    } catch (e) {
      btn.disabled = false;
      setStatus("warn", "Güncelleme hatası: " + e.message);
      openUrl(su);
    }
  }

  $("updateBtn").addEventListener("click", function () { runUpdate($("updateBtn")); });
  $("loginUpdateBtn").addEventListener("click", function () { runUpdate($("loginUpdateBtn")); });

  /* ================================================================== */
  /*  Başlangıç                                                           */
  /* ================================================================== */

  (function init() {
    $("appVersion").textContent = "v" + CURRENT_VERSION;
    populatePresets();
    var prefs = loadPrefs();
    if (prefs.voFolder) $("voFolderInput").value = prefs.voFolder;
    if (prefs.voGap) $("voGapInput").value = prefs.voGap;
    if (prefs.alignMode) $("voAlignMode").value = prefs.alignMode;
    if (typeof prefs.levelMatch === "boolean") $("mxLevelMatch").checked = prefs.levelMatch;
    if (prefs.mxOut) $("mxOutInput").value = prefs.mxOut;
    log("Panel yüklendi: Odium Audition Plugin v" + CURRENT_VERSION + " · eklenti klasörü " + extensionDir());
    try { checkForUpdate(); } catch (e) {}
    if (prefs.role === "voice" || prefs.role === "mixer") enterRole(prefs.role);
  })();
})();
