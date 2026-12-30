// Hesap yönetimi:  npm run yonet -- <komut> [değer]
import { readableCode } from "../src/crypto.js";
import { adminCall, deriveKey, die, readSecrets } from "./ortak.mjs";

const HELP = `
Kullanım: npm run yonet -- <komut> [değer]

  liste                    Bütün hesaplar
  davet                    Davet kodunu göster
  davet-yenile [kod]       Yeni davet kodu üret (eskisi çalışmaz olur)
  kayit davetli            Kayıt için davet kodu iste (varsayılan)
  kayit acik               Herkes kayıt olabilsin
  kayit kapali             Yeni kayıt alma
  olustur "<kullanıcı>"    Hesabı geçici şifreyle yeniden oluştur (yoksa aç). Kişi ilk girişte
                           kullanıcı adını ve şifresini kendi belirler
  kurtar "<kullanıcı>"     Yeni kurtarma kodu üret (kodunu kaybeden için)
  yonetici "<kullanıcı>"   Panelde "Kullanıcılar" ekranını aç (yonetici-al geri alır)
  kapat "<kullanıcı>"      Hesabı kapat, açık oturumlarını düşür
  ac "<kullanıcı>"         Kapatılan hesabı aç
  sil "<kullanıcı>"        Hesabı kalıcı olarak sil
`;

const [command, ...rest] = process.argv.slice(2);
const value = rest.join(" ").trim();
const secrets = readSecrets();
if (!command || command === "yardim") { console.log(HELP); process.exit(0); }
if (!secrets.url || !secrets.adminKey) die("Bu bilgisayarda yönetici anahtarı yok (.gizli.json). Önce 'npm run kur' çalıştır.");
const call = (name, body) => adminCall(secrets.url, secrets.adminKey, name, body);
const needUser = () => value || die("Kullanıcı adını yaz. Örnek: npm run yonet -- " + command + ' "Ad Soyad"');
const date = (ms) => (ms ? new Date(ms).toLocaleDateString("tr-TR") : "-");

try {
  switch (command) {
    case "liste": {
      const { users } = await call("users");
      console.table(users.map((u) => ({
        Kullanıcı: u.username,
        Durum: u.disabled ? "kapalı" : u.must_change ? "ilk girişini bekliyor" : "etkin",
        Yönetici: u.is_admin ? "evet" : "",
        Kayıt: date(u.created_at),
        "Son giriş": date(u.last_login_at)
      })));
      break;
    }
    case "davet": console.log("Davet kodu: " + (await call("invite")).inviteCode); break;
    case "davet-yenile": console.log("Yeni davet kodu: " + (await call("invite", value ? { code: value } : { rotate: true })).inviteCode); break;
    case "kayit": console.log("Kayıt modu: " + (await call("invite", { mode: value })).registration); break;
    case "olustur": {
      const password = readableCode(2, 5).toLowerCase();
      const r = await call("create", { username: needUser(), key: deriveKey(value, password) });
      console.log((r.created ? "Hesap açıldı: " : "Hesap yeniden oluşturuldu: ") + r.username +
        "\nGeçici şifre: " + password + "  (14 gün geçerli)\nBu bilgilerle girince panel kendi kullanıcı adını ve şifresini belirletir.");
      break;
    }
    case "kurtar": {
      const r = await call("recovery", { username: needUser() });
      console.log(r.username + " için kurtarma kodu: " + r.recoveryCode + "\nPanelde: Giriş bilgimi unuttum > Kurtarma koduyla.");
      break;
    }
    case "yonetici": console.log("Yönetici yapıldı: " + (await call("role", { username: needUser(), admin: true })).username); break;
    case "yonetici-al": console.log("Yöneticilik alındı: " + (await call("role", { username: needUser(), admin: false })).username); break;
    case "kapat": console.log("Kapatıldı: " + (await call("disable", { username: needUser(), disabled: true })).username); break;
    case "ac": console.log("Açıldı: " + (await call("disable", { username: needUser(), disabled: false })).username); break;
    case "sil": console.log("Silindi: " + (await call("remove", { username: needUser() })).username); break;
    default: console.log(HELP); process.exitCode = 1;
  }
} catch (e) { die(e.message); }
