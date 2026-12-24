(function (global) {
  // Panel <-> Audition (ExtendScript, jsx/host.jsx) köprüsü.
  // Tüm host fonksiyonları JSON metni döndürür: { ok, message, code?, extra? }.
  // Hiçbir çağrı sonsuza dek beklemez: Audition açık bir uyarı penceresi yüzünden yanıt
  // vermezse çağrı süre sonunda HOST_BUSY ile biter ve panel kullanılabilir kalır.

  var MINUTE = 60000;
  var QUICK = 20000;
  var PLACE_BATCH = 40;

  var hostLoadState = "unknown"; // unknown | ready | failed
  var inflight = 0;              // Audition'ın henüz yanıtlamadığı çağrılar
  var lastCallAt = 0;
  var TIMED_OUT = {};

  function getCSInterface() {
    if (typeof global.CSInterface === "undefined") return null;
    try { return new global.CSInterface(); } catch (e) { return null; }
  }

  function fail(message, code) {
    return { ok: false, message: message, code: code || "BRIDGE" };
  }

  function extendScriptString(value) {
    return String(value)
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "\\'")
      .replace(/\r/g, "\\r")
      .replace(/\n/g, "\\n")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");
  }

  function evalRaw(script, timeoutMs) {
    return new Promise(function (resolve) {
      var cs = getCSInterface();
      if (!cs || !cs.evalScript) { resolve(null); return; }
      var answered = false;
      var timer = setTimeout(function () { resolve(TIMED_OUT); }, timeoutMs);
      inflight++;
      lastCallAt = Date.now();
      function finish(result) {
        if (answered) return;
        answered = true;
        inflight--;
        clearTimeout(timer);
        resolve(result);
      }
      try { cs.evalScript(script, finish); } catch (e) { finish(null); }
    });
  }

  function isEvalError(result) {
    return !result || result === "EvalScript error." || result === "undefined";
  }

  // host.jsx manifest ScriptPath ile yüklenir; yüklenmemişse eklenti klasöründen yüklenir.
  function ensureHostLoaded() {
    if (hostLoadState === "ready") return Promise.resolve(true);
    var cs = getCSInterface();
    if (!cs) return Promise.resolve(false);
    return evalRaw("typeof AU_hostPing === 'function' ? 'AU_OK' : 'AU_HOST_MISSING'", QUICK).then(function (result) {
      if (result === TIMED_OUT) return TIMED_OUT;
      if (result === "AU_OK") { hostLoadState = "ready"; return true; }
      var extensionPath = "";
      try { extensionPath = cs.getSystemPath(global.SystemPath && global.SystemPath.EXTENSION ? global.SystemPath.EXTENSION : "extension"); } catch (e) {}
      if (!extensionPath) { hostLoadState = "failed"; return false; }
      var jsxPath = (extensionPath + "/jsx/host.jsx").replace(/\\/g, "/");
      return evalRaw("$.evalFile('" + extendScriptString(jsxPath) + "'); typeof AU_hostPing === 'function' ? 'AU_OK' : 'AU_HOST_LOAD_FAILED'", QUICK).then(function (loaded) {
        hostLoadState = loaded === "AU_OK" ? "ready" : "failed";
        return hostLoadState === "ready";
      });
    });
  }

  function busy() {
    return fail("Audition şu an yanıt vermiyor. Audition'da açık bir uyarı ya da ayar penceresi varsa kapatıp tekrar dene.", "HOST_BUSY");
  }

  function parseResult(raw, functionName) {
    if (raw === TIMED_OUT) return busy();
    if (isEvalError(raw)) {
      hostLoadState = "unknown"; // betik düşmüş olabilir; sonraki çağrı yeniden yükler
      return fail("Audition komutu çalıştırılamadı (" + functionName + ").", "EVAL_ERROR");
    }
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.ok === "boolean") return parsed;
    } catch (e) {}
    return fail("Audition'dan beklenmeyen yanıt: " + String(raw).slice(0, 200), "BAD_RESPONSE");
  }

  // Host fonksiyonunu çağırır; asla reddetmez, her zaman { ok, message, ... } döner.
  function call(functionName, payload, timeoutMs) {
    if (!getCSInterface()) return Promise.resolve(fail("Panel Audition içinde çalışmıyor (CSInterface yok).", "NO_CEP"));
    return ensureHostLoaded().then(function (ready) {
      if (ready === TIMED_OUT) return busy();
      if (!ready) return fail("Panelin Audition bağlantısı (host.jsx) yüklenemedi.", "HOST_MISSING");
      var arg = payload === undefined ? "" : "'" + extendScriptString(JSON.stringify(payload)) + "'";
      return evalRaw(functionName + "(" + arg + ")", timeoutMs || QUICK).then(function (raw) { return parseResult(raw, functionName); });
    });
  }

  // Uzun replik listesini gruplar halinde dizer: Audition tek çağrıda dakikalarca kilitlenmez,
  // panel de ilerlemeyi gösterir. Dönen sonuç tek çağrıdakiyle aynı biçimdedir.
  function placeClips(payload, onProgress) {
    var clips = payload.clips || [];
    var total = { placed: 0, failed: 0, failures: [], positionMismatch: 0, session: null };
    var trackIndexes = null;

    function finish(error) {
      var ok = !error && total.placed > 0 && total.failed === 0;
      return {
        ok: ok,
        message: error ? error.message : (total.placed + " clip yerleştirildi, " + total.failed + " başarısız."),
        code: error ? error.code : (ok ? undefined : (total.placed ? "PARTIAL" : "NONE_PLACED")),
        extra: total
      };
    }

    function next(from) {
      if (from >= clips.length && from > 0) return Promise.resolve(finish(null));
      var part = {};
      for (var k in payload) part[k] = payload[k];
      part.clips = clips.slice(from, from + PLACE_BATCH);
      if (from > 0) {
        delete part.refuseIfTrackHasClips;
        part.trackIndexes = trackIndexes || {};
      }
      return call("AU_placeClips", part, 15 * MINUTE).then(function (r) {
        var x = r.extra;
        if (!x || typeof x.placed !== "number") return finish(r);
        total.placed += x.placed;
        total.failed += x.failed;
        total.positionMismatch += x.positionMismatch || 0;
        total.failures = total.failures.concat(x.failures || []);
        total.session = x.session || total.session;
        trackIndexes = trackIndexes || x.trackIndexes;
        if (onProgress) onProgress(Math.min(clips.length, from + PLACE_BATCH), clips.length);
        return next(from + PLACE_BATCH);
      });
    }

    return next(0);
  }

  global.AuditionBridge = {
    call: call,
    // Yanıtsız çağrı varken yenisini sıraya eklememek için. Bir dakikadan sonra yeniden denenir:
    // Audition düşen bir betiğin yanıtını hiç göndermeyebilir.
    isWaiting: function () { return inflight > 0 && Date.now() - lastCallAt < MINUTE; },
    ping: function () { return call("AU_hostPing"); },
    getSessionInfo: function (sessionPath, preferActive) { return call("AU_getSessionInfo", { sessionPath: sessionPath || "", preferActive: !!preferActive }); },
    placeClips: placeClips,
    readTakeClips: function (payload) { return call("AU_readTakeClips", payload, 2 * MINUTE); },
    saveSession: function (sessionPath) { return call("AU_saveSession", { sessionPath: sessionPath || "" }, 5 * MINUTE); },
    exportSessionCopy: function (sessionPath, targetPath) { return call("AU_exportSessionCopy", { sessionPath: sessionPath || "", targetPath: targetPath }, 180 * MINUTE); },
    openSession: function (path) { return call("AU_openSession", { path: path }, 15 * MINUTE); },
    mixdownStart: function (sessionPath, muteTrackNames) { return call("AU_mixdownStart", { sessionPath: sessionPath || "", muteTrackNames: muteTrackNames || [] }, 45 * MINUTE); },
    mixdownPoll: function () { return call("AU_mixdownPoll", undefined, 45 * MINUTE); },
    mixdownFinish: function (outPath, cancel) { return call("AU_mixdownFinish", { outPath: outPath || "", cancel: !!cancel }, 45 * MINUTE); },
    probeApi: function () { return call("AU_probeApi"); }
  };
})(window);
