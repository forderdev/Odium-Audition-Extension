import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { usernameKey } from "../src/names.js";
import { deriveKey } from "../scripts/ortak.mjs";
import { ADMIN_KEY, admin, openPanel, startServer } from "./yardimci.mjs";

let s, invite;
before(async () => {
  s = await startServer({ MAIL_FROM: "test@example.com", BREVO_API_KEY: "xkeysib-test" });
  invite = (await admin(s.url, "invite")).inviteCode;
});
after(() => s.stop());
const clearLimits = () => s.db.prepare("DELETE FROM limits").run();
const code = (c) => (e) => { assert.equal(e.code, c, e.message); return true; };
const join = (auth, username, password, more) => auth.register({ username, password, inviteCode: invite, email: "", remember: true, ...more });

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
  const r = await join(auth, "Deniz", "gizli-sifre", { inviteCode: " " + invite.toLowerCase().replace(/-/g, " ") });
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

test("e-posta koduyla sıfırlama; hesabın varlığı sızmaz; 5 yanlıştan sonra kod yanar", async () => {
  await clearLimits();
  await join(openPanel(s.url).auth, "Selin", "ilk-sifre-1", { email: "selin@example.com" });
  const p = openPanel(s.url);
  s.mails.length = 0;
  assert.equal((await p.auth.requestEmailCode("Olmayan Biri")).ok, true);
  assert.equal(s.mails.length, 0);
  await p.auth.requestEmailCode("Selin");
  for (let i = 0; i < 50 && !s.mails.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.mails[0].body.to[0].email, "selin@example.com");
  const sent = /kodun: (\d{8})/.exec(s.mails[0].body.textContent)[1];
  await assert.rejects(p.auth.resetWithEmailCode("Selin", "00000000", "yeni-sifre-2", true), code("BAD_CODE"));
  await p.auth.resetWithEmailCode("Selin", sent, "yeni-sifre-2", true);
  await assert.rejects(p.auth.resetWithEmailCode("Selin", sent, "yeni-sifre-3", true), code("BAD_CODE"));

  s.mails.length = 0;
  await p.auth.requestEmailCode("Selin");
  for (let i = 0; i < 50 && !s.mails.length; i++) await new Promise((r) => setTimeout(r, 20));
  const second = /kodun: (\d{8})/.exec(s.mails[0].body.textContent)[1];
  for (let i = 0; i < 5; i++) await assert.rejects(p.auth.resetWithEmailCode("Selin", "11111111", "yeni-sifre-4", true), code("BAD_CODE"));
  await assert.rejects(p.auth.resetWithEmailCode("Selin", second, "yeni-sifre-4", true), code("BAD_CODE"));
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
  await s.db.prepare("UPDATE users SET created_at = ?1 WHERE username = 'Geç Kalan'").bind(Date.now() - 46 * 86400000).run();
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
  const rotated = await admin(s.url, "invite", { rotate: true });
  assert.notEqual(rotated.inviteCode, invite);
  await assert.rejects(join(openPanel(s.url).auth, "Eski Kod", "ilk-sifre-1"), code("BAD_INVITE"));
  invite = rotated.inviteCode;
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
  const dump = JSON.stringify([(await s.db.prepare("SELECT * FROM users").all()).results, (await s.db.prepare("SELECT * FROM sessions").all()).results]);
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
