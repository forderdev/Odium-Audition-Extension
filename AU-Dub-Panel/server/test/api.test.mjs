import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { usernameKey } from "../src/names.js";
import { deriveKey } from "../scripts/ortak.mjs";
import { ADMIN_KEY, admin, openPanel, startServer } from "./yardimci.mjs";

let s;
before(async () => {
  s = await startServer({ MAIL_FROM: "test@example.com", BREVO_API_KEY: "xkeysib-test" });
});
after(() => s.stop());
const clearLimits = () => s.db.run("DELETE FROM odium.limits", []);
const code = (c) => (e) => { assert.equal(e.code, c, e.message); return true; };
const newCode = async (note = "") => (await admin(s.url, "invite-create", { notes: [note] })).invites[0].code;
const join = async (auth, username, password, more) => auth.register({ username, password, inviteCode: (more && more.inviteCode) || await newCode(), email: "", remember: true, ...more });

test("panel ve sunucu kullanıcı adını aynı sadeleştirir, aynı şifre anahtarını türetir", async () => {
  const { auth } = openPanel(s.url);
  for (const n of ["Odium", " ODİUM ", "odıum", "Çağrı  Işık", "ŞÜKRÜ", "I\u0307rem", "ayşe_01", "", null]) assert.equal(auth.usernameKey(n), usernameKey(n));
  assert.equal(usernameKey("ODİUM"), usernameKey("odıum"));
  const key = deriveKey("Çağrı Işık", "Şifre123");
  assert.equal(await auth.deriveKey("çağrı ışık", "Şifre123"), key);
  assert.equal(await openPanel(s.url, undefined, { noNode: true }).auth.deriveKey("çağrı ışık", "Şifre123"), key, "WebCrypto yedeği");
});

test("kayıt davet kodu ister; kod küçük harf ve boşlukla da yazılabilir", async () => {
  const { auth } = openPanel(s.url);
  await assert.rejects(join(auth, "Deniz", "gizli-sifre", { inviteCode: "ODIUM-0000-0000" }), code("BAD_INVITE"));
  const r = await join(auth, "Deniz", "gizli-sifre", { inviteCode: " " + (await newCode()).toLowerCase().replace(/-/g, " ") });
  assert.match(r.recoveryCode, /^([0-9A-Z]{4}-){3}[0-9A-Z]{4}$/);
  assert.equal(auth.isOpen(), true);
  await assert.rejects(join(openPanel(s.url).auth, "DENİZ", "baska-sifre"), code("USERNAME_TAKEN"));
  await assert.rejects(join(openPanel(s.url).auth, "a", "baska-sifre"), code("BAD_USERNAME"));
  await assert.rejects(join(openPanel(s.url).auth, "Biri", "baska-sifre", { email: "bozuk" }), code("BAD_EMAIL"));
});

test("giriş, beni hatırla, panel yeniden açılınca oturum, çıkış", async () => {
  await join(openPanel(s.url).auth, "Ece", "ilk-sifre-1");
  const p = openPanel(s.url);
  await assert.rejects(p.auth.login("Ece", "yanlis", true), code("BAD_LOGIN"));
  await assert.rejects(p.auth.login("Olmayan", "yanlis", true), code("BAD_LOGIN"));
  await p.auth.login("ECE", "ilk-sifre-1", true);
  const again = openPanel(s.url, p.storage);
  assert.equal(again.auth.isOpen(), true);
  assert.equal(await again.auth.verify(), "ok");
  const token = JSON.parse(p.storage.local.getItem("odium.session.v3")).token;
  await again.auth.logout();
  assert.equal(openPanel(s.url, p.storage).auth.isOpen(), false);
  assert.equal((await fetch(s.url + "/v1/me", { headers: { Authorization: "Bearer " + token } })).status, 401);
});

test("beni hatırla kapalıysa oturum yalnızca açık pencerede kalır", async () => {
  await join(openPanel(s.url).auth, "Kaan", "ilk-sifre-1");
  const p = openPanel(s.url);
  await p.auth.login("Kaan", "ilk-sifre-1", false);
  assert.equal(p.storage.local.getItem("odium.session.v3"), null);
  assert.ok(p.storage.session.getItem("odium.session.v3"));
});

test("kurtarma koduyla sıfırlama: eski şifre, eski kod ve eski oturumlar geçersiz olur", async () => {
  const old = openPanel(s.url);
  const { recoveryCode } = await join(old.auth, "Mert", "ilk-sifre-1");
  const p = openPanel(s.url);
  await assert.rejects(p.auth.resetWithRecovery("Mert", "0000-0000-0000-0000", "yeni-sifre-2", true), code("BAD_RECOVERY"));
  const r = await p.auth.resetWithRecovery("mert", recoveryCode.toLowerCase().replace(/-/g, " "), "yeni-sifre-2", true);
  assert.notEqual(r.recoveryCode, recoveryCode);
  assert.equal(await old.auth.verify(), "closed");
  await assert.rejects(openPanel(s.url).auth.login("Mert", "ilk-sifre-1", true), code("BAD_LOGIN"));
  await openPanel(s.url).auth.login("Mert", "yeni-sifre-2", true);
  await assert.rejects(openPanel(s.url).auth.resetWithRecovery("Mert", recoveryCode, "x-sifre-333", true), code("BAD_RECOVERY"));
});

const codeFor = (mail, name) => new RegExp("adın: " + name + "\\nSıfırlama kodun: (\\d{8})").exec(mail.body.textContent)[1];

test("adını da şifresini de unutan: e-postada kullanıcı adı ve kod gelir; hesabın varlığı sızmaz", async () => {
  await clearLimits();
  await join(openPanel(s.url).auth, "Selin", "ilk-sifre-1", { email: "Selin@Example.com" });
  await join(openPanel(s.url).auth, "Selin Mix", "ilk-sifre-1", { email: "selin@example.com" });
  const p = openPanel(s.url);
  s.mails.length = 0;
  for (const kim of ["Olmayan Biri", "yok@example.com", ""]) assert.deepEqual(await p.auth.requestEmailCode(kim), { ok: true });
  await s.settled();
  assert.equal(s.mails.length, 0);
  await p.auth.requestEmailCode(" SELIN@example.com ");
  await s.settled();
  assert.equal(s.mails.length, 1, "aynı adrese bağlı hesaplar tek e-postada");
  assert.equal(s.mails[0].body.to[0].email, "Selin@Example.com");
  await assert.rejects(p.auth.resetWithEmailCode("selin@example.com", "00000000", "yeni-sifre-2", true), code("BAD_CODE"));
  const r = await p.auth.resetWithEmailCode("selin@example.com", codeFor(s.mails[0], "Selin Mix"), "yeni-sifre-2", true);
  assert.equal(r.user.username, "Selin Mix", "panel kullanıcı adını öğrenir");
  assert.ok(r.recoveryCode);
  await openPanel(s.url).auth.login("Selin Mix", "yeni-sifre-2", true);
  await openPanel(s.url).auth.login("Selin", "ilk-sifre-1", true);
  await assert.rejects(p.auth.resetWithEmailCode("selin@example.com", codeFor(s.mails[0], "Selin Mix"), "yeni-sifre-3", true), code("BAD_CODE"));
});

test("hatırlatma istemenin sınırı yok; tek bir kod 5 yanlıştan sonra yanar, yenisi istenir", async () => {
  await clearLimits();
  const p = openPanel(s.url);
  s.mails.length = 0;
  for (let i = 0; i < 40; i++) await p.auth.requestEmailCode("Selin");
  await s.settled();
  assert.equal(s.mails.length, 40);
  const last = codeFor(s.mails[39], "Selin");
  for (let i = 0; i < 5; i++) await assert.rejects(p.auth.resetWithEmailCode("Selin", "11111111", "yeni-sifre-4", true), code("BAD_CODE"));
  await assert.rejects(p.auth.resetWithEmailCode("Selin", last, "yeni-sifre-4", true), code("BAD_CODE"));
  await p.auth.requestEmailCode("Selin");
  await s.settled();
  await p.auth.resetWithEmailCode("Selin", codeFor(s.mails[40], "Selin"), "yeni-sifre-4", true);
});

test("ilk girişte kullanıcı adı da değiştirilebilir; başkasının adı alınamaz", async () => {
  await admin(s.url, "import", { users: [{ username: "Eski Ad", key: deriveKey("Eski Ad", "eski-1234") }] });
  const p = openPanel(s.url);
  const setup = await p.auth.login("Eski Ad", "eski-1234", true);
  await assert.rejects(p.auth.claim(setup, "SELİN", "benim-sifrem", "", true), code("USERNAME_TAKEN"));
  await assert.rejects(p.auth.claim(setup, "x", "benim-sifrem", "", true), code("BAD_USERNAME"));
  const r = await p.auth.claim(setup, "Yeni Ad", "benim-sifrem", "yeni@example.com", true);
  assert.deepEqual([r.user.username, r.user.email], ["Yeni Ad", "yeni@example.com"]);
  await openPanel(s.url).auth.login("yeni ad", "benim-sifrem", true);
  await assert.rejects(openPanel(s.url).auth.login("Eski Ad", "eski-1234", true), code("BAD_LOGIN"));
});

test("yönetici hesabı yeniden oluşturur: eski şifre ve oturum düşer, kişi kendi bilgilerini belirler", async () => {
  await clearLimits();
  const old = openPanel(s.url);
  await join(old.auth, "Unutan Kişi", "ilk-sifre-1");
  const r = await admin(s.url, "create", { username: "unutan kişi", key: deriveKey("unutan kişi", "gecici-1") });
  assert.deepEqual([r.created, r.username], [false, "Unutan Kişi"]);
  assert.equal(await old.auth.verify(), "closed");
  await assert.rejects(old.auth.login("Unutan Kişi", "ilk-sifre-1", true), code("BAD_LOGIN"));
  await assert.rejects(join(openPanel(s.url).auth, "Unutan Kişi", "ele-gecir"), code("USERNAME_TAKEN"));
  const p = openPanel(s.url);
  await p.auth.claim(await p.auth.login("Unutan Kişi", "gecici-1", true), "Hatırlayan", "benim-sifrem", "", true);
  await openPanel(s.url).auth.login("Hatırlayan", "benim-sifrem", true);
  assert.equal((await admin(s.url, "create", { username: "Yepyeni", key: deriveKey("Yepyeni", "gecici-1") })).created, true);
  assert.equal((await openPanel(s.url).auth.login("Yepyeni", "gecici-1", true)).mustChange, true);
});

test("panelden yönetim: yalnızca yönetici hesabı; şifre değiştirir, hesap açar, kendi hesabına dokunamaz", async () => {
  await clearLimits();
  const boss = openPanel(s.url), other = openPanel(s.url);
  await join(boss.auth, "Yönetici", "ilk-sifre-1");
  await join(other.auth, "Sıradan", "ilk-sifre-1");
  for (const a of ["users", "invite", "invites", "invite-create", "invite-delete", "create", "disable", "remove", "role"]) await assert.rejects(other.auth.admin(a, { username: "Yönetici", key: "A".repeat(43) }), code("NOT_ADMIN"));
  await admin(s.url, "role", { username: "yönetici", admin: true });
  assert.equal(await boss.auth.verify(), "ok");
  assert.equal(boss.auth.user().isAdmin, true);
  assert.ok((await boss.auth.admin("users")).users.some((u) => u.username === "Yönetici" && u.is_admin === 1));
  for (const a of ["import", "recovery"]) await assert.rejects(boss.auth.admin(a, { users: [], username: "Sıradan" }), code("BAD_ADMIN_KEY"));
  for (const a of ["disable", "remove", "role"]) await assert.rejects(boss.auth.admin(a, { username: "YÖNETİCİ" }), code("OWN_ACCOUNT"));
  await assert.rejects(boss.auth.adminSetPassword("yönetici", "gecici-12"), code("OWN_ACCOUNT"));

  await boss.auth.adminSetPassword("Sıradan", "gecici-12");
  assert.equal(await other.auth.verify(), "closed");
  await assert.rejects(join(openPanel(s.url).auth, "Sıradan", "ele-gecir"), code("USERNAME_TAKEN"));
  await other.auth.claim(await other.auth.login("Sıradan", "gecici-12", true), "Sıradan", "benim-sifrem", "", true);
  await assert.rejects(boss.auth.adminSetPassword("Sıradan", "gecici-12", true), code("USERNAME_TAKEN"));
  await boss.auth.adminSetPassword("Taze Kişi", "gecici-12", true);
  await assert.rejects(join(openPanel(s.url).auth, "Taze Kişi", "ele-gecir"), code("USERNAME_TAKEN"));

  // Eski şifresi herkese açık olan hesap yönetici olamaz; şifresi değiştirilince olabilir.
  const v2 = { users: [{ username: "Eski Patron", key: deriveKey("Eski Patron", "eski-1234") }] };
  await admin(s.url, "import", v2);
  await assert.rejects(boss.auth.admin("role", { username: "Eski Patron", admin: true }), code("NOT_CLAIMED"));
  await boss.auth.adminSetPassword("Eski Patron", "gecici-12");
  await boss.auth.admin("role", { username: "Eski Patron", admin: true });
  await boss.auth.admin("remove", { username: "Eski Patron" });
  assert.equal((await admin(s.url, "import", v2)).added, 0, "silinen v2 hesabı yeniden gelmez");

  // Kişiye özel, tek kullanımlık davet kodları
  const { invites: [ali, veli] } = await boss.auth.admin("invite-create", { notes: ["Ali", "  Veli   Can "] });
  assert.deepEqual([ali.note, veli.note], ["Ali", "Veli Can"]);
  assert.notEqual(ali.code, veli.code);
  await assert.rejects(join(openPanel(s.url).auth, "Sıradan", "ilk-sifre-1", { inviteCode: ali.code }), code("USERNAME_TAKEN"));
  await join(openPanel(s.url).auth, "Ali", "ilk-sifre-1", { inviteCode: ali.code }); // başarısız deneme kodu yakmaz
  await assert.rejects(join(openPanel(s.url).auth, "Ali İki", "ilk-sifre-1", { inviteCode: ali.code }), (e) => e.code === "BAD_INVITE" && /kullanılmış/.test(e.message));
  const race = await Promise.allSettled(["Yarış Bir", "Yarış İki", "Yarış Üç"].map((n) => join(openPanel(s.url).auth, n, "ilk-sifre-1", { inviteCode: veli.code })));
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1, "aynı anda tek kişi");
  const list = (await boss.auth.admin("invites")).invites;
  assert.equal(list.find((i) => i.code === ali.code).used_by, "Ali");
  await assert.rejects(boss.auth.admin("invite-delete", { code: ali.code }), code("NO_INVITE"));
  const spare = await newCode("Vazgeçilen");
  await boss.auth.admin("invite-delete", { code: spare });
  await assert.rejects(join(openPanel(s.url).auth, "Geç Gelen", "ilk-sifre-1", { inviteCode: spare }), code("BAD_INVITE"));
  // Yayındaki 3.0 paneli: hep kullanılmamış, sahipsiz bir kod gösterir; elle yazılan kod da tek kişiliktir.
  const named = await newCode("Ayrılmış");
  const shown = (await boss.auth.admin("invite")).inviteCode;
  assert.notEqual(shown, named);
  assert.equal((await boss.auth.admin("invite")).inviteCode, shown);
  await join(openPanel(s.url).auth, "Gösterilen", "ilk-sifre-1", { inviteCode: shown });
  assert.notEqual((await boss.auth.admin("invite")).inviteCode, shown);
  await assert.rejects(boss.auth.admin("invite", { code: "a-b" }), code("BAD_CODE_FORMAT"));
  assert.equal((await boss.auth.admin("invite", { code: " dublaj-2027 " })).inviteCode, "DUBLAJ-2027");
  await assert.rejects(boss.auth.admin("invite", { code: "DUBLAJ 2027" }), code("INVITE_EXISTS"));
  await join(openPanel(s.url).auth, "Kodlu", "ilk-sifre-1", { inviteCode: "dublaj 2027" });

  await boss.auth.admin("role", { username: "Sıradan", admin: true });
  await other.auth.admin("role", { username: "Yönetici", admin: false });
  await assert.rejects(boss.auth.admin("users"), code("NOT_ADMIN"));
});

test("hesap ayarları: şifre, e-posta ve kurtarma kodu mevcut şifreyi ister", async () => {
  const p = openPanel(s.url);
  await join(p.auth, "Berk", "ilk-sifre-1");
  await assert.rejects(p.auth.changePassword("yanlis", "yeni-sifre-2"), code("BAD_PASSWORD"));
  await p.auth.changePassword("ilk-sifre-1", "yeni-sifre-2");
  assert.equal(await p.auth.verify(), "ok");
  assert.equal((await p.auth.changeEmail("yeni-sifre-2", "berk@example.com")).user.email, "berk@example.com");
  const { recoveryCode } = await p.auth.newRecoveryCode("yeni-sifre-2");
  await openPanel(s.url).auth.resetWithRecovery("Berk", recoveryCode, "yeni-sifre-3", true);
});

test("v2'den aktarılan hesap: eski şifre yalnızca yeni şifre belirletir", async () => {
  await clearLimits();
  const users = [["Eski Üye", "eski-1234"], ["Unutkan", "eski-1234"]].map(([u, pw]) => ({ username: u, key: deriveKey(u, pw) }));
  assert.deepEqual((({ added, skipped }) => ({ added, skipped }))(await admin(s.url, "import", { users })), { added: 2, skipped: 0 });
  assert.equal((await admin(s.url, "import", { users })).added, 0, "tekrar aktarım güvenli");

  const p = openPanel(s.url);
  const setup = await p.auth.login("eski üye", "eski-1234", true);
  assert.equal(setup.mustChange, true);
  assert.equal(p.auth.isOpen(), false);
  assert.equal((await fetch(s.url + "/v1/me", { headers: { Authorization: "Bearer " + setup.token } })).status, 403);
  await assert.rejects(p.auth.claim(setup, "Eski Üye", "eski-1234", "", true), code("SAME_PASSWORD"));
  assert.ok((await p.auth.claim(setup, "Eski Üye", "benim-sifrem", "", true)).recoveryCode);
  await assert.rejects(openPanel(s.url).auth.login("Eski Üye", "eski-1234", true), code("BAD_LOGIN"));

  await join(openPanel(s.url).auth, "Unutkan", "benim-sifrem"); // eski şifresini unutan, davet koduyla alır
  await assert.rejects(join(openPanel(s.url).auth, "Eski Üye", "ele-gecir"), code("USERNAME_TAKEN"));

  await admin(s.url, "import", { users: [{ username: "Geç Kalan", key: deriveKey("Geç Kalan", "eski-1234") }] });
  await s.db.run("UPDATE odium.users SET claim_until = $1 WHERE username = 'Geç Kalan'", [Date.now() - 1000]);
  await assert.rejects(openPanel(s.url).auth.login("Geç Kalan", "eski-1234", true), code("LEGACY_EXPIRED"));
});

test("yönetim: anahtarsız erişim yok; kapatılan hesap hemen düşer; kurtarma kodu üretilir", async () => {
  const p = openPanel(s.url);
  await join(p.auth, "Naz", "ilk-sifre-1");
  assert.equal((await admin(s.url, "users", {}, "yanlis-anahtar-0123456789")).status, 401);
  assert.equal((await admin(s.url, "constructor")).status, 404);
  await admin(s.url, "disable", { username: "naz", disabled: true });
  assert.equal(await p.auth.verify(), "closed");
  await assert.rejects(p.auth.login("Naz", "ilk-sifre-1", true), code("ACCOUNT_DISABLED"));
  await admin(s.url, "disable", { username: "naz", disabled: false });
  const { recoveryCode } = await admin(s.url, "recovery", { username: "naz" });
  await p.auth.resetWithRecovery("Naz", recoveryCode, "yeni-sifre-2", true);
  const list = await admin(s.url, "users");
  assert.ok(list.users.some((u) => u.username === "Naz"));
  assert.ok(!JSON.stringify(list).includes("hash"));
  await admin(s.url, "invite", { mode: "kapali" });
  await assert.rejects(join(openPanel(s.url).auth, "Kapali", "ilk-sifre-1"), code("REGISTRATION_CLOSED"));
  await admin(s.url, "invite", { mode: "davetli" });
  await admin(s.url, "remove", { username: "naz" });
  await assert.rejects(p.auth.login("Naz", "yeni-sifre-2", true), code("BAD_LOGIN"));
});

test("art arda yanlış şifre kilitlenir", async () => {
  await clearLimits();
  const { auth } = openPanel(s.url);
  for (let i = 0; i < 8; i++) await assert.rejects(auth.login("Ece", "yanlis" + i, true), code("BAD_LOGIN"));
  await assert.rejects(auth.login("Ece", "ilk-sifre-1", true), (e) => e.code === "TOO_MANY" && e.retryMinutes >= 1);
  await clearLimits();
  await auth.login("Ece", "ilk-sifre-1", true);
});

test("veritabanında şifre, kod veya oturum anahtarı düz metin durmaz", async () => {
  const p = openPanel(s.url);
  const { recoveryCode } = await join(p.auth, "Sızıntı Testi", "cok-gizli-sifre");
  const token = JSON.parse(p.storage.local.getItem("odium.session.v3")).token;
  const dump = JSON.stringify([await s.db.all("SELECT * FROM odium.users", []), await s.db.all("SELECT * FROM odium.sessions", [])]);
  for (const secret of ["cok-gizli-sifre", deriveKey("Sızıntı Testi", "cok-gizli-sifre"), recoveryCode, token]) assert.ok(!dump.includes(secret));
});

test("sunucuya ulaşılamazsa açık oturum 30 gün çalışır, sonra yeniden giriş ister", async () => {
  const p = openPanel(s.url);
  await join(p.auth, "Yolda", "ilk-sifre-1");
  p.storage.local.removeItem("odium.authUrl.v3");
  const off = openPanel("http://127.0.0.1:9", p.storage);
  assert.equal(await off.auth.verify(), "offline");
  assert.equal(off.auth.isOpen(), true);
  class Later extends Date { static now() { return super.now() + 31 * 86400000; } }
  assert.equal(openPanel("http://127.0.0.1:9", p.storage, { Date: Later }).auth.isOpen(), false);
});

test("kurulumu yarım sunucu ve bozuk istek anlaşılır hata döner", async () => {
  const half = await startServer({ ADMIN_KEY: "" });
  try { assert.equal((await (await fetch(half.url + "/v1/status")).json()).code, "NOT_READY"); } finally { await half.stop(); }
  assert.equal((await fetch(s.url + "/v1/login", { method: "POST", body: "{bozuk" })).status, 400);
  assert.equal((await fetch(s.url + "/v1/login", { method: "POST", body: JSON.stringify({ username: "a", key: "kisa" }) })).status, 400);
  const pre = await fetch(s.url + "/v1/login", { method: "OPTIONS" });
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "*");
});
