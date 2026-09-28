(function (global) {
  (global.__odiumAuthShards = global.__odiumAuthShards || []).push({ order: 20, shift: 4, u: [109], p: [105, 112, 107] });

  // Panel <-> Audition (ExtendScript, jsx/host.jsx) köprüsü.
  // Tüm host fonksiyonları JSON metni döndürür: { ok, message, code?, extra? }.

  var hostLoadState = "unknown"; // unknown | ready | failed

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

  function evalRaw(script) {
    return new Promise(function (resolve) {
      var cs = getCSInterface();
      if (!cs || !cs.evalScript) { resolve(null); return; }
      cs.evalScript(script, function (result) { resolve(result); });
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
    return evalRaw("typeof AU_hostPing === 'function' ? 'AU_OK' : 'AU_HOST_MISSING'").then(function (result) {
      if (result === "AU_OK") { hostLoadState = "ready"; return true; }
      var extensionPath = "";
      try { extensionPath = cs.getSystemPath(global.SystemPath && global.SystemPath.EXTENSION ? global.SystemPath.EXTENSION : "extension"); } catch (e) {}
      if (!extensionPath) { hostLoadState = "failed"; return false; }
      var jsxPath = (extensionPath + "/jsx/host.jsx").replace(/\\/g, "/");
      return evalRaw("$.evalFile('" + extendScriptString(jsxPath) + "'); typeof AU_hostPing === 'function' ? 'AU_OK' : 'AU_HOST_LOAD_FAILED'").then(function (loaded) {
        hostLoadState = loaded === "AU_OK" ? "ready" : "failed";
        return hostLoadState === "ready";
      });
    });
  }

  function parseResult(raw, functionName) {
    if (isEvalError(raw)) return fail("Audition komutu çalıştırılamadı (" + functionName + "). Audition'ı yeniden başlatmayı dene.", "EVAL_ERROR");
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed.ok === "boolean") return parsed;
    } catch (e) {}
    return fail("Audition'dan beklenmeyen yanıt: " + String(raw).slice(0, 200), "BAD_RESPONSE");
  }

  // Host fonksiyonunu çağırır; asla reddetmez, her zaman { ok, message, ... } döner.
  function call(functionName, payload) {
    if (!getCSInterface()) return Promise.resolve(fail("Panel Audition içinde çalışmıyor (CSInterface yok).", "NO_CEP"));
    return ensureHostLoaded().then(function (ready) {
      if (!ready) return fail("Panelin Audition bağlantısı (host.jsx) yüklenemedi. Eklentiyi yeniden kur.", "HOST_MISSING");
      var arg = payload === undefined ? "" : "'" + extendScriptString(JSON.stringify(payload)) + "'";
      return evalRaw(functionName + "(" + arg + ")").then(function (raw) { return parseResult(raw, functionName); });
    });
  }

  global.AuditionBridge = {
    call: call,
    ping: function () { return call("AU_hostPing"); },
    getSessionInfo: function (sessionPath, preferActive) { return call("AU_getSessionInfo", { sessionPath: sessionPath || "", preferActive: !!preferActive }); },
    placeClips: function (payload) { return call("AU_placeClips", payload); },
    readTakeClips: function (payload) { return call("AU_readTakeClips", payload); },
    saveSession: function (sessionPath) { return call("AU_saveSession", { sessionPath: sessionPath || "" }); },
    exportSessionCopy: function (sessionPath, targetPath) { return call("AU_exportSessionCopy", { sessionPath: sessionPath || "", targetPath: targetPath }); },
    openSession: function (path) { return call("AU_openSession", { path: path }); },
    mixdownStart: function (sessionPath, muteTrackNames) { return call("AU_mixdownStart", { sessionPath: sessionPath || "", muteTrackNames: muteTrackNames || [] }); },
    mixdownPoll: function () { return call("AU_mixdownPoll"); },
    mixdownFinish: function (outPath, cancel) { return call("AU_mixdownFinish", { outPath: outPath || "", cancel: !!cancel }); },
    probeApi: function () { return call("AU_probeApi"); }
  };
})(window);
