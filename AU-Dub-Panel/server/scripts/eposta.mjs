// Şifre sıfırlama kodunu e-postayla göndermeyi açar:  npm run eposta
import { createInterface } from "node:readline/promises";
import { die, readSecrets, wrangler } from "./ortak.mjs";

const secrets = readSecrets();
if (!secrets.url) die("Önce 'npm run kur' çalıştır.");

console.log(`
E-posta göndermek için ücretsiz bir servis gerekiyor:

  1) Brevo  (brevo.com)   Alan adı gerekmez. Senders bölümünde bir adres doğrula,
                          SMTP & API > API Keys'ten anahtar oluştur (xkeysib- ile başlar).
  2) Resend (resend.com)  odiumtr.com gibi bir alan adını doğrulayabiliyorsan.
                          API Keys'ten anahtar oluştur (re_ ile başlar).
`);
const rl = createInterface({ input: process.stdin, output: process.stdout });
const key = (await rl.question("API anahtarı: ")).trim();
const from = (await rl.question("Gönderen adres (serviste doğruladığın): ")).trim();
rl.close();

const name = key.startsWith("re_") ? "RESEND_API_KEY" : key.startsWith("xkeysib-") ? "BREVO_API_KEY" : "";
if (!name) die("Anahtar tanınmadı. Resend anahtarı re_, Brevo anahtarı xkeysib- ile başlar.");
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) die("Gönderen adres geçerli değil.");
wrangler(["secret", "put", name], { input: key, capture: true });
wrangler(["secret", "put", "MAIL_FROM"], { input: from, capture: true });
console.log("\nTamam. Panelde 'Şifremi unuttum' ekranında e-posta seçeneği artık görünecek.");
