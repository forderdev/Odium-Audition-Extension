/*
  Minimal CSInterface bridge for Odium Audition Plugin.
  Purpose: provide the small subset we need now: evalScript().
  In a real CEP panel, Adobe exposes window.__adobe_cep__; this wrapper exposes
  window.CSInterface so the app can call ExtendScript in jsx/host.jsx.
*/
(function (global) {
  "use strict";

  if (global.CSInterface) return;

  var SystemPath = {
    USER_DATA: "userData",
    COMMON_FILES: "commonFiles",
    MY_DOCUMENTS: "myDocuments",
    APPLICATION: "application",
    EXTENSION: "extension",
    HOST_APPLICATION: "hostApplication"
  };

  function safeJson(value, fallback) {
    try { return JSON.parse(value); } catch (e) { return fallback; }
  }

  function CSInterface() {}

  CSInterface.prototype.evalScript = function (script, callback) {
    if (global.__adobe_cep__ && typeof global.__adobe_cep__.evalScript === "function") {
      global.__adobe_cep__.evalScript(script, callback || function () {});
      return;
    }

    if (callback) {
      callback(JSON.stringify({
        ok: false,
        message: "__adobe_cep__ yok. Panel Audition CEP icinde degil veya CEP baglantisi acilmamis."
      }));
    }
  };

  // Adobe'nin resmi CSInterface'i gibi: CEP "file:///C:/..." biçiminde URL-kodlu
  // yol döndürür; önek soyulup çözülmezse yol hiçbir dosyayı bulamaz
  // (v1.x'te paketle gelen ffmpeg.exe bu yüzden hiç bulunamıyordu).
  CSInterface.prototype.getSystemPath = function (pathType) {
    if (!(global.__adobe_cep__ && typeof global.__adobe_cep__.getSystemPath === "function")) return "";
    var path = String(global.__adobe_cep__.getSystemPath(pathType) || "");
    try { path = decodeURI(path); } catch (e) {}
    if (/^file:\/\/\/[a-zA-Z]:/.test(path)) path = path.substring(8);
    else if (path.indexOf("file://") === 0) path = path.substring(7);
    return path;
  };

  CSInterface.prototype.getHostEnvironment = function () {
    if (global.__adobe_cep__ && typeof global.__adobe_cep__.getHostEnvironment === "function") {
      return safeJson(global.__adobe_cep__.getHostEnvironment(), {});
    }
    return {};
  };

  CSInterface.prototype.getOSInformation = function () {
    if (global.__adobe_cep__ && typeof global.__adobe_cep__.getOSInformation === "function") {
      return global.__adobe_cep__.getOSInformation();
    }
    return global.navigator ? global.navigator.platform : "unknown";
  };

  global.CSInterface = CSInterface;
  global.SystemPath = SystemPath;
})(window);
