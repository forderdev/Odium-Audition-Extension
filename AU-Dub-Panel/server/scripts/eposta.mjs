// Kullanıcı adını ve şifre sıfırlama kodunu e-postayla göndermeyi açar:  npm run eposta
import { ask, die, readSecrets, requireToken, supabase } from "./ortak.mjs";

const { ref } = readSecrets();
if (!ref) die("Önce 'npm run kur' çalıştır.");

console.log(`
E-posta göndermek için ücretsiz bir servis gerekiyor:

  1) Brevo  (brevo.com)   Alan adı gerekmez. Senders bölümünde bir adres doğrula,
                          SMTP & API > API Keys'ten anahtar oluştur (xkeysib- ile başlar).
  2) Resend (resend.com)  odiumtr.com gibi bir alan adını doğrulayabiliyorsan.
                          API Keys'ten anahtar oluştur (re_ ile başlar).
`);
await requireToken();
const key = process.env.ODIUM_MAIL_KEY || await ask("API anahtarı: ");
const from = process.env.ODIUM_MAIL_FROM || await ask("Gönderen adres (serviste doğruladığın): ");
const name = key.startsWith("re_") ? "RESEND_API_KEY" : key.startsWith("xkeysib-") ? "BREVO_API_KEY" : "";
if (!name) die("Anahtar tanınmadı. Resend anahtarı re_, Brevo anahtarı xkeysib- ile başlar.");
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) die("Gönderen adres geçerli değil.");
await supabase("POST", "/v1/projects/" + ref + "/secrets", [{ name, value: key }, { name: "MAIL_FROM", value: from }]);
console.log("\nTamam. Panelde 'Giriş bilgimi unuttum' ekranında e-posta seçeneği artık görünecek.");
