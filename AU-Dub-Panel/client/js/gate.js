(function (global) {
  // Hesap ekranları: giriş, kayıt, şifre sıfırlama, v2 hesabını sahiplenme, kurtarma kodu.
  // Sunucu çağrıları auth.js'te; burada yalnızca ekran ve metin var.

  var Auth = global.OdiumAuth, UI = global.OdiumUI, Help = global.OdiumHelp, el = UI.el;
  var MIN_PASSWORD = 8;
  var NAME_KEY = "odium.lastUser.v3";

  var root = global.document.getElementById("gate");
  var body = root.querySelector(".gate-body");
  var onEnter = null;
  var openHelp = null;
  var info = null;            // sunucu durumu: { mail, registration }
  var screen = "";
  var loginMessage = "";
  var remember = true;

  function lastName() { try { return localStorage.getItem(NAME_KEY) || ""; } catch (e) { return ""; } }
  function keepName(name) { try { localStorage.setItem(NAME_KEY, name); } catch (e) {} }

  /* ---------------- alanlar ---------------- */

  function passwordProblem(value, all) {
    if (value.length < MIN_PASSWORD) return "En az " + MIN_PASSWORD + " karakter olmalı.";
    if (all && all.username && Auth.usernameKey(value) === Auth.usernameKey(all.username)) return "Şifre kullanıcı adınla aynı olamaz.";
    if (/^(.)\1+$|^0?12345678?\d*$|^qwertyui|^(password|parola|şifre|sifre)\d*$/i.test(value)) return "Bu şifre kolay tahmin edilir. Başka bir şey dene.";
    return "";
  }
  function nameProblem(value) {
    var clean = value.trim().replace(/\s+/g, " ");
    if (clean.length < 3 || clean.length > 32) return "3 ile 32 karakter arasında olmalı.";
    return /^[\p{L}\p{N} ._-]+$/u.test(clean) ? "" : "Harf, rakam, boşluk, nokta, tire ve alt çizgi kullanabilirsin.";
  }
  function emailProblem(value) {
    return value.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? "Adres eksik görünüyor." : "";
  }

  function nameField(extra) {
    var f = { name: "username", label: "Kullanıcı adı", value: lastName(), autocomplete: "username" };
    for (var k in extra || {}) f[k] = extra[k];
    return f;
  }
  function newPasswordField(label) {
    return { name: "password", label: label || "Şifren", type: "password", autocomplete: "new-password", hint: "En az " + MIN_PASSWORD + " karakter. Başka yerde kullanmadığın bir şey seç.", check: passwordProblem };
  }
  function emailField() {
    return { name: "email", label: "E-posta", type: "email", optional: true, hint: "Kullanıcı adını ya da şifreni unutursan bu adresle kurtarırsın.", check: emailProblem };
  }
  function rememberBox() {
    var input = el("input", { type: "checkbox", onchange: function () { remember = input.checked; } });
    input.checked = remember;
    return el("label", { class: "check" }, [input, el("span", { text: "Beni hatırla" })]);
  }

  function errorHelp(e) {
    var topic = Help.forError(e);
    return topic ? el("button", { class: "link-btn", type: "button", text: "Ne yapmalıyım?", onclick: function () { openHelp(topic.id); } }) : null;
  }

  /* ---------------- ekranlar ---------------- */

  function draw(name, title, lead, nodes, focus) {
    screen = name;
    UI.clear(body);
    root.setAttribute("data-screen", name);
    var h = el("h1", { class: "gate-title", text: title, tabindex: "-1" });
    body.appendChild(h);
    if (lead) body.appendChild(el("p", { class: "gate-lead", text: lead }));
    nodes.forEach(function (n) { if (n) body.appendChild(n); });
    root.scrollTop = 0;
    if (focus && focus.focus) focus.focus(); else h.focus();
  }

  function links(list) {
    return el("div", { class: "gate-links" }, list.filter(Boolean).map(function (l) {
      return el("button", { class: "link-btn", type: "button", text: l[0], onclick: l[1] });
    }));
  }

  function showLogin(message) {
    loginMessage = message || "";
    if (!Auth.hasServer()) { showNoServer(); return; }
    var form = UI.form({
      fields: [nameField(), { name: "password", label: "Şifre", type: "password", autocomplete: "current-password" }],
      extra: [rememberBox()],
      button: "Giriş yap", busy: "Giriş yapılıyor…", errorHelp: errorHelp,
      submit: function (v) {
        return Auth.login(v.username, v.password, remember).then(function (r) {
          keepName(v.username.trim());
          if (r.mustChange) showClaim(r, v.password); else enter();
        });
      }
    });
    draw("login", "Giriş yap", loginMessage, [form.node, links([
      ["Giriş bilgimi unuttum", function () { showForgot(!!(info && info.mail)); }],
      info && info.registration === "kapali" ? null : ["Kayıt ol", showRegister]
    ])], form);
  }

  function showRegister() {
    var needsInvite = !info || info.registration !== "acik";
    var form = UI.form({
      fields: [
        needsInvite ? { name: "inviteCode", label: "Davet kodu", placeholder: "ODIUM-XXXX-XXXX", hint: "Sana özel. Stüdyo yöneticisinden iste." } : null,
        nameField({ hint: "Ekipte seni tanıdıkları ad.", check: nameProblem }),
        newPasswordField(),
        info && info.mail ? emailField() : null
      ].filter(Boolean),
      extra: [rememberBox()],
      button: "Hesabımı oluştur", busy: "Hesap oluşturuluyor…", errorHelp: errorHelp,
      submit: function (v) {
        return Auth.register({ username: v.username, password: v.password, inviteCode: v.inviteCode || "", email: v.email || "", remember: remember }).then(function (r) {
          keepName(v.username.trim());
          showRecoveryCode(r.recoveryCode, !!v.email);
        });
      }
    });
    draw("register", "Hesap oluştur", "", [form.node, links([["Zaten hesabım var", function () { showLogin(); }], ["Eski hesabım vardı", function () { openHelp("ilk-giris"); }]])], form);
  }

  // İlk giriş: eski ya da yöneticinin verdiği geçici şifre yalnızca buraya kadar getirir.
  function showClaim(setup, oldPassword) {
    var form = UI.form({
      fields: [
        nameField({ value: setup.user.username, hint: "İstersen değiştir. Bundan sonra bu adla gireceksin.", check: nameProblem }),
        { name: "password", label: "Yeni şifren", type: "password", autocomplete: "new-password", hint: "En az " + MIN_PASSWORD + " karakter. Eski şifren artık geçmez.", check: function (value, all) {
          return value === oldPassword ? "Eski şifreni kullanamazsın." : passwordProblem(value, all);
        } },
        info && info.mail && !setup.user.email ? emailField() : null
      ].filter(Boolean),
      button: "Kaydet", busy: "Kaydediliyor…", errorHelp: errorHelp,
      submit: function (v) {
        return Auth.claim(setup, v.username, v.password, v.email || "", remember).then(function (r) { keepName(r.user.username); showRecoveryCode(r.recoveryCode, !!r.user.email); });
      }
    });
    draw("claim", "Hoş geldin, " + setup.user.username, "Kullanıcı adını ve şifreni kendin belirle. Şifreni bundan sonra yalnız sen bilirsin.", [form.node], form);
  }

  function showForgot(byMail) {
    var tabs = info && info.mail ? el("div", { class: "seg" }, [
      el("button", { type: "button", "aria-pressed": String(!!byMail), text: "E-postayla", onclick: function () { showForgot(true); } }),
      el("button", { type: "button", "aria-pressed": String(!byMail), text: "Kurtarma koduyla", onclick: function () { showForgot(false); } })
    ]) : null;
    var form = byMail ? UI.form({
      fields: [{ name: "identity", label: "E-posta adresin", autocomplete: "email", hint: "Hesabına ekli adres. Kullanıcı adını biliyorsan onu da yazabilirsin." }],
      button: "E-postama gönder", busy: "Gönderiliyor…", errorHelp: errorHelp,
      submit: function (v) { return Auth.requestEmailCode(v.identity).then(function () { showEmailCode(v.identity); }); }
    }) : UI.form({
      fields: [nameField(), { name: "code", label: "Kurtarma kodu", placeholder: "XXXX-XXXX-XXXX-XXXX", hint: "Kayıt olurken ya da şifreni son değiştirdiğinde verilen kod." }, newPasswordField("Yeni şifren")],
      extra: [rememberBox()],
      button: "Şifremi değiştir", busy: "Değiştiriliyor…", errorHelp: errorHelp,
      submit: function (v) {
        return Auth.resetWithRecovery(v.username, v.code, v.password, remember).then(function (r) { keepName(v.username.trim()); showRecoveryCode(r.recoveryCode, false); });
      }
    });
    draw("forgot", "Giriş bilgini kurtar", byMail ? "Kullanıcı adın ve şifre sıfırlama kodun e-postana gelir." : "", [tabs, form.node, links([["Girişe dön", function () { showLogin(); }], [byMail ? "E-postam yok" : "Kodum da yok", function () { openHelp("sifremi-unuttum"); }]])], form);
  }

  function showEmailCode(identity) {
    var form = UI.form({
      fields: [{ name: "code", label: "E-postadaki kod", placeholder: "12345678", hint: "20 dakika geçerli. Gelmediyse gereksiz (spam) klasörüne bak." }, {
        name: "password", label: "Yeni şifren", type: "password", autocomplete: "new-password", hint: "En az " + MIN_PASSWORD + " karakter.",
        check: function (value) { return passwordProblem(value); }
      }],
      extra: [rememberBox()],
      button: "Şifremi değiştir", busy: "Değiştiriliyor…", errorHelp: errorHelp,
      submit: function (v) { return Auth.resetWithEmailCode(identity, v.code, v.password, remember).then(function (r) { keepName(r.user.username); showRecoveryCode(r.recoveryCode, true); }); }
    });
    draw("code", "E-postana bak", "Bu bilgiye bağlı bir hesap varsa kullanıcı adın ve kodun birkaç dakika içinde gelir. Şifreni hatırlıyorsan kodsuz giriş yapabilirsin.", [form.node, links([["Yeniden gönder", function () { showForgot(true); }], ["Girişe dön", function () { showLogin(); }]])], form);
  }

  function recoveryCard(code, label) {
    var button = el("button", { class: "btn", type: "button", onclick: function () {
      button.lastChild.textContent = UI.copy(code) ? "Kopyalandı" : "Kopyalanamadı, elle yaz";
    } }, [UI.icon("copy"), el("span", { text: label || "Kodu kopyala" })]);
    return el("div", { class: "code-card" }, [el("div", { class: "code", text: code }), button]);
  }

  function showRecoveryCode(code, hasMail) {
    var go = el("button", { class: "btn btn-primary block", type: "button", text: "Sakladım, panele gir", onclick: enter });
    draw("recovery", "Bu kodu sakla", "Kullanıcı adın: " + Auth.user().username + ". Şifreni unutursan yenisini bu kodla kendin belirlersin. Kod bir daha gösterilmez; not defterine ya da telefonuna kaydet." +
      (hasMail && info && info.mail ? " Kodu kaybedersen e-postanla da kurtarabilirsin." : ""), [recoveryCard(code), go]);
  }

  function showNoServer(checking) {
    draw("noserver", checking ? "Bağlanıyor" : "Hesap sunucusu bulunamadı",
      checking ? "Hesap sunucusunun adresi alınıyor…" : "Panel, hesap sunucusunun adresini internetten alır. Bağlantını kontrol edip yeniden dene.",
      checking ? [] : [
        el("button", { class: "btn btn-primary block", type: "button", text: "Yeniden dene", onclick: function () { showNoServer(true); hooks.retry(); } }),
        links([["Ne yapmalıyım?", function () { openHelp("hesap-sunucu"); }]])
      ]);
  }

  /* ---------------- dışarıya ---------------- */

  var hooks = {};

  function enter() {
    root.hidden = true;
    UI.clear(body);
    screen = "";
    if (onEnter) onEnter();
  }

  function loadStatus() {
    if (!Auth.hasServer()) return;
    Auth.status().then(function (s) {
      var changed = !info || info.mail !== s.mail || info.registration !== s.registration;
      info = s;
      // Kişi henüz bir şey yazmadıysa ekran sunucunun ayarına göre tazelenir.
      if (changed && screen === "login" && !Array.prototype.some.call(body.querySelectorAll("input[type=password]"), function (i) { return i.value; })) showLogin(loginMessage);
    }, function () {});
  }

  global.OdiumGate = {
    MIN_PASSWORD: MIN_PASSWORD,
    passwordProblem: passwordProblem,
    nameProblem: nameProblem,
    recoveryCard: recoveryCard,
    serverInfo: function () { return info; },
    isOpen: function () { return !root.hidden; },
    init: function (o) { onEnter = o.onEnter; openHelp = o.openHelp; hooks = o; },
    close: enter,
    // waiting: sunucu adresi henüz bilinmiyor, güncelleme dosyası bekleniyor.
    open: function (message, waiting) {
      root.hidden = false;
      loginMessage = message || "";
      if (!Auth.hasServer()) showNoServer(waiting); else { showLogin(message); loadStatus(); }
    },
    // Güncelleme dosyası geldi (ya da gelemedi).
    serverChanged: function () {
      if (root.hidden) return;
      if (screen === "noserver") { if (Auth.hasServer()) showLogin(loginMessage); else showNoServer(false); }
      loadStatus();
    }
  };
})(window);
