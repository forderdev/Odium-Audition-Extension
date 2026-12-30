(function (global) {
  // Hesap istemcisi: sunucu çağrıları ve oturum. Ekran yok (bkz. gate.js).
  //
  // Şifre bu bilgisayardan çıkmaz; ondan türetilen anahtar gönderilir (PBKDF2, 310.000 tur).
  // Oturum açıkken sunucuya ulaşılamazsa panel OFFLINE_DAYS gün çalışmaya devam eder:
  // kayıt ortasında internet gitti diye kimse dışarıda kalmaz.

  var STORE_KEY = "odium.session.v3";
  var SERVER_KEY = "odium.authUrl.v3";
  var OFFLINE_DAYS = 30;
  var TIMEOUT_MS = 15000;
  var ITERATIONS = 310000;

  var serverUrl = "";
  var session = null;

  function authError(code, message, extra) {
    var e = new Error(message);
    e.code = code;
    e.userFacing = true;
    if (extra) for (var k in extra) if (k !== "ok" && k !== "message") e[k] = extra[k];
    return e;
  }

  // server/src/names.js ile AYNI kural (test: server/test/api.test.mjs).
  function usernameKey(name) {
    return String(name == null ? "" : name).normalize("NFKC").trim().replace(/\s+/g, " ")
      .replace(/[İIı]/g, "i").toLowerCase().replace(/\u0307/g, "");
  }

  function toBase64Url(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function nodeCrypto() {
    try {
      var req = (global.cep_node && global.cep_node.require) ? global.cep_node.require : global.require;
      return req ? req("crypto") : null;
    } catch (e) { return null; }
  }

  function deriveKey(username, password) {
    var pass = String(password).normalize("NFKC");
    var salt = "odium-audition/v1|" + usernameKey(username);
    var nc = nodeCrypto();
    if (nc && nc.pbkdf2) {
      return new Promise(function (resolve, reject) {
        nc.pbkdf2(pass, salt, ITERATIONS, 32, "sha256", function (err, key) { if (err) reject(err); else resolve(toBase64Url(key)); });
      });
    }
    var enc = new TextEncoder();
    return global.crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveBits"]).then(function (k) {
      return global.crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: ITERATIONS }, k, 256);
    }).then(function (bits) { return toBase64Url(new Uint8Array(bits)); });
  }

  /* ---------------- sunucu ---------------- */

  function cleanUrl(url) {
    var u = String(url || "").trim().replace(/\/+$/, "");
    return /^https:\/\/[^\s/]+(\/[\w./-]+)?$/.test(u) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/[\w./-]+)?$/.test(u) ? u : "";
  }

  // Güncelleme dosyasından gelen adres; bir sonraki açılış için saklanır.
  function setServer(url) {
    var u = cleanUrl(url);
    if (!u || u === serverUrl) return false;
    serverUrl = u;
    try { localStorage.setItem(SERVER_KEY, u); } catch (e) {}
    return true;
  }

  function call(method, path, body, token) {
    if (!serverUrl) return Promise.reject(authError("NO_SERVER", "Hesap sunucusu henüz bağlanmamış."));
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;
    var headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    var request = fetch(serverUrl + path, {
      method: method,
      headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().then(null, function () { return null; }).then(function (data) {
        if (data && data.ok) return data;
        if (data && data.code) throw authError(data.code, data.message, data);
        throw authError("SERVER_ERROR", "Hesap sunucusu beklenmeyen bir yanıt verdi (HTTP " + res.status + ").");
      });
    }, function () {
      throw authError("OFFLINE", "Hesap sunucusuna ulaşılamadı. İnternet bağlantını kontrol et.");
    });
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        if (controller) controller.abort();
        reject(authError("OFFLINE", "Hesap sunucusu yanıt vermedi. İnternet bağlantını kontrol edip tekrar dene."));
      }, TIMEOUT_MS);
    });
    function stop() { clearTimeout(timer); }
    var out = Promise.race([request, timeout]);
    out.then(stop, stop);
    return out;
  }

  /* ---------------- oturum ---------------- */

  function readStore() {
    var stores = ["localStorage", "sessionStorage"];
    for (var i = 0; i < stores.length; i++) {
      try {
        var s = JSON.parse(global[stores[i]].getItem(STORE_KEY) || "null");
        if (s && s.token && s.user) return s;
      } catch (e) {}
    }
    return null;
  }

  function writeStore() {
    try { localStorage.removeItem(STORE_KEY); sessionStorage.removeItem(STORE_KEY); } catch (e) {}
    if (!session) return;
    try { (session.remember ? localStorage : sessionStorage).setItem(STORE_KEY, JSON.stringify(session)); } catch (e2) {}
  }

  function accept(data, remember) {
    session = { token: data.token, user: data.user, remember: !!remember, verifiedAt: Date.now() };
    writeStore();
    return data;
  }

  function isOpen() {
    return !!session && Date.now() - (session.verifiedAt || 0) < OFFLINE_DAYS * 86400000;
  }

  // Kayıtlı oturumu sunucuda doğrular. "ok" | "offline" (çalışmaya devam) | "closed" (yeniden giriş).
  function verify() {
    if (!session) return Promise.resolve("closed");
    var token = session.token;
    return call("GET", "/v1/me", null, token).then(function (data) {
      if (!session || session.token !== token) return "ok";
      session.user = data.user;
      session.verifiedAt = Date.now();
      writeStore();
      return "ok";
    }, function (e) {
      if (e.code === "SESSION_EXPIRED" || e.code === "ACCOUNT_DISABLED" || e.code === "MUST_CHANGE") {
        if (session && session.token === token) { session = null; writeStore(); }
        return "closed";
      }
      return isOpen() ? "offline" : "closed";
    });
  }

  function login(username, password, remember) {
    return deriveKey(username, password).then(function (key) {
      return call("POST", "/v1/login", { username: username, key: key, remember: !!remember });
    }).then(function (data) {
      return data.mustChange ? data : accept(data, remember);
    });
  }

  function register(form) {
    return deriveKey(form.username, form.password).then(function (key) {
      return call("POST", "/v1/register", { username: form.username, key: key, inviteCode: form.inviteCode, email: form.email, remember: !!form.remember });
    }).then(function (data) { return accept(data, form.remember); });
  }

  // İlk giriş: geçici ya da eski bilgiler yerine kendi kullanıcı adı ve şifresi.
  function claim(setup, username, newPassword, email, remember) {
    return deriveKey(username, newPassword).then(function (key) {
      return call("POST", "/v1/password", { username: username, newKey: key, email: email, remember: !!remember }, setup.token);
    }).then(function (data) { return accept(data, remember); });
  }

  function resetWithRecovery(username, code, newPassword, remember) {
    return deriveKey(username, newPassword).then(function (key) {
      return call("POST", "/v1/reset/recovery", { username: username, recoveryCode: code, newKey: key, remember: !!remember });
    }).then(function (data) { return accept(data, remember); });
  }

  // identity: e-posta adresi ya da kullanıcı adı. E-postada kullanıcı adı ve kod birlikte gelir.
  function requestEmailCode(identity) { return call("POST", "/v1/reset/email", { identity: identity }); }

  function resetWithEmailCode(identity, code, newPassword, remember) {
    return call("POST", "/v1/reset/code", { identity: identity, code: code }).then(function (setup) {
      return claim(setup, setup.user.username, newPassword, "", remember);
    });
  }

  function changePassword(current, next) {
    var name = session.user.username, remember = session.remember, token = session.token;
    return Promise.all([deriveKey(name, current), deriveKey(name, next)]).then(function (keys) {
      return call("POST", "/v1/password", { currentKey: keys[0], newKey: keys[1], remember: remember }, token);
    }).then(function (data) { return accept(data, remember); });
  }

  function changeEmail(current, email) {
    return deriveKey(session.user.username, current).then(function (key) {
      return call("POST", "/v1/email", { currentKey: key, email: email }, session.token);
    }).then(function (data) { session.user = data.user; writeStore(); return data; });
  }

  function newRecoveryCode(current) {
    return deriveKey(session.user.username, current).then(function (key) {
      return call("POST", "/v1/recovery-code", { currentKey: key }, session.token);
    }).then(function (data) { session.user.hasRecovery = true; writeStore(); return data; });
  }

  /* ---------------- yönetici ---------------- */

  function admin(action, body) { return call("POST", "/v1/admin/" + action, body || {}, session && session.token); }

  // Geçici şifre: kişi bununla girince kendi kullanıcı adını ve şifresini belirler.
  function adminSetPassword(username, password, onlyNew) {
    return deriveKey(username, password).then(function (key) { return admin("create", { username: username, key: key, onlyNew: !!onlyNew }); });
  }

  function logout() {
    var token = session && session.token;
    session = null;
    writeStore();
    return token ? call("POST", "/v1/logout", {}, token).then(null, function () {}) : Promise.resolve();
  }

  (function init() {
    var cached = "";
    try { cached = localStorage.getItem(SERVER_KEY) || ""; } catch (e) {}
    serverUrl = cleanUrl(cached) || cleanUrl(global.OdiumConfig && global.OdiumConfig.authUrl);
    session = readStore();
    // v2'nin "beni hatırla" kaydı (gömülü hesap imzası) artık kullanılmıyor.
    try { localStorage.removeItem("odium.auth.remember.v1"); sessionStorage.removeItem("odium.auth.v1"); } catch (e2) {}
  })();

  global.OdiumAuth = {
    usernameKey: usernameKey,
    deriveKey: deriveKey,
    setServer: setServer,
    hasServer: function () { return !!serverUrl; },
    status: function () { return call("GET", "/v1/status"); },
    user: function () { return session ? session.user : null; },
    isOpen: isOpen,
    verify: verify,
    login: login,
    register: register,
    claim: claim,
    resetWithRecovery: resetWithRecovery,
    requestEmailCode: requestEmailCode,
    resetWithEmailCode: resetWithEmailCode,
    changePassword: changePassword,
    changeEmail: changeEmail,
    newRecoveryCode: newRecoveryCode,
    admin: admin,
    adminSetPassword: adminSetPassword,
    logout: logout
  };
})(window);
