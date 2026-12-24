// Hesap sunucusunu kurar ve paneli ona bağlar:  npm install && npm run kur
// Tekrar çalıştırmak güvenlidir: var olan veritabanı, hesaplar ve anahtarlar korunur.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { DB_NAME, PANEL_DIR, SECRETS_FILE, WRANGLER_TOML, adminCall, die, readJson, readSecrets, wrangler, writeJson } from "./ortak.mjs";
import { legacyImportPayload } from "./eski-hesaplar.mjs";

const step = (n, text) => console.log("\n[" + n + "/6] " + text);

function parseJsonOutput(text) {
  const start = text.search(/[[{]/);
  try { return JSON.parse(text.slice(start)); } catch { return null; }
}

async function ask(question) {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

async function waitUntilReady(url) {
  // Yeni açılan workers.dev adresinin yayılması birkaç dakika sürebilir.
  const until = Date.now() + Number(process.env.ODIUM_READY_TIMEOUT_MS || 5 * 60 * 1000);
  let last = "";
  while (Date.now() < until) {
    try {
      const res = await fetch(url + "/v1/status", { signal: AbortSignal.timeout(10000) });
      const data = await res.json();
      if (data.ok && data.service === "odium-hesap") return;
      last = data.message || "HTTP " + res.status;
    } catch (e) { last = e.message; }
    process.stdout.write(".");
    await new Promise((r) => setTimeout(r, 3000));
  }
  die("Sunucu yayınlandı ama yanıt vermiyor (" + last + "). Birkaç dakika sonra 'npm run kur' komutunu tekrar çalıştır.");
}

console.log("Odium hesap sunucusu kurulumu");

step(1, "Cloudflare hesabı");
if (wrangler(["whoami"], { capture: true, allowFail: true }).out.includes("not authenticated")) {
  console.log("Tarayıcı açılacak. Cloudflare hesabınla giriş yapıp izin ver (hesap ücretsiz, kart istemez).");
  wrangler(["login"]);
}

step(2, "Veritabanı");
const listDbs = () => parseJsonOutput(wrangler(["d1", "list", "--json"], { capture: true }).out) || [];
let db = listDbs().find((d) => d.name === DB_NAME);
if (!db) {
  wrangler(["d1", "create", DB_NAME], { capture: true });
  db = listDbs().find((d) => d.name === DB_NAME);
}
const dbId = db && (db.uuid || db.database_id);
if (!dbId) die("Veritabanı oluşturulamadı. Cloudflare panelinde D1 bölümünü kontrol et.");
writeFileSync(WRANGLER_TOML, readFileSync(WRANGLER_TOML, "utf8").replace(/^database_id = ".*"$/m, 'database_id = "' + dbId + '"'));
wrangler(["d1", "migrations", "apply", DB_NAME, "--remote"], { input: "y\n" });

step(3, "Sunucu yayınlanıyor");
const outFile = path.join(tmpdir(), "odium-deploy-" + process.pid + ".ndjson");
wrangler(["deploy"], { env: { WRANGLER_OUTPUT_FILE_PATH: outFile } });
let url = "";
if (existsSync(outFile)) {
  for (const line of readFileSync(outFile, "utf8").split("\n").filter(Boolean)) {
    const entry = JSON.parse(line);
    if (entry.type === "deploy" && entry.targets) url = entry.targets.find((t) => /^https?:\/\//.test(t)) || url;
  }
  rmSync(outFile);
}
if (!url) url = await ask("Yukarıda yazan https://odium-hesap....workers.dev adresini yapıştır: ");
url = url.replace(/\/+$/, "");
if (!/^https?:\/\/[^\s/]+$/.test(url)) die("Sunucu adresi alınamadı.");

step(4, "Güvenlik anahtarları");
const secrets = readSecrets();
const remote = (parseJsonOutput(wrangler(["secret", "list", "--format", "json"], { capture: true, allowFail: true }).out) || []).map((s) => s.name);
if (!remote.includes("PEPPER")) {
  // Kayıpsa bütün şifreler geçersiz olur; bu yüzden var olanın üzerine asla yazılmaz.
  secrets.pepper = secrets.pepper || randomBytes(32).toString("base64url");
  wrangler(["secret", "put", "PEPPER"], { input: secrets.pepper, capture: true });
}
if (!remote.includes("ADMIN_KEY") || !secrets.adminKey) {
  secrets.adminKey = randomBytes(32).toString("base64url");
  wrangler(["secret", "put", "ADMIN_KEY"], { input: secrets.adminKey, capture: true });
}
secrets.url = url;
writeJson(SECRETS_FILE, secrets, 0o600);
console.log("Anahtarlar kaydedildi: " + SECRETS_FILE + "  (kimseyle paylaşma, git'e girmez)");
process.stdout.write("Sunucu bekleniyor");
await waitUntilReady(url);
console.log(" hazır.");

step(5, "Eski hesaplar ve davet kodu");
const legacy = legacyImportPayload();
if (legacy.users.length) {
  const r = await adminCall(url, secrets.adminKey, "import", legacy);
  console.log("v2 hesapları: " + r.added + " aktarıldı, " + r.skipped + " zaten vardı. Herkes ilk girişte kendi şifresini belirleyecek.");
} else {
  console.log("Git geçmişinde v2 hesabı bulunamadı; atlandı. (Depoyu ZIP olarak indirdiysen 'git clone' ile al ve komutu tekrarla.)");
}
const invite = await adminCall(url, secrets.adminKey, "invite", {});

step(6, "Panel sunucuya bağlanıyor");
for (const file of ["version.json", "installer/version.json"]) {
  const full = path.join(PANEL_DIR, file);
  const data = readJson(full, {});
  data.authUrl = url;
  writeJson(full, data);
}
const configFile = path.join(PANEL_DIR, "client", "js", "config.js");
const config = readFileSync(configFile, "utf8");
const patched = config.replace(/authUrl: "[^"]*"/, 'authUrl: "' + url + '"');
if (!patched.includes('authUrl: "' + url + '"')) die("client/js/config.js içinde authUrl satırı bulunamadı.");
writeFileSync(configFile, patched);

const leftovers = ["client/js/auth", "client/js/authGate.js"].filter((f) => existsSync(path.join(PANEL_DIR, f)));
if (leftovers.length) console.log("\nDİKKAT: v2'nin gömülü hesap dosyaları hâlâ duruyor. Kurulum dosyasını derlemeden önce sil: " + leftovers.join(", "));

console.log(`
=====================================================
 HAZIR
 Sunucu     : ${url}
 Davet kodu : ${invite.inviteCode}
 (Yeni kayıt olacak kişiye bu kodu ver.)
=====================================================
Sırada: değişen dosyaları GitHub'a yükle ve sürümü yayınla.
Adımlar: AU-Dub-Panel/YAYINLAMA.md, 3. adımdan devam et.

İsteğe bağlı: şifre sıfırlama kodunu e-postayla da göndermek için  npm run eposta
`);
