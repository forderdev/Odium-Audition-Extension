// Hesap sunucusunu Supabase'e kurar ve paneli ona bağlar:  npm run kur
// Tekrar çalıştırmak güvenlidir: var olan proje, hesaplar ve şifre anahtarı korunur.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FUNCTION_NAME, PANEL_DIR, PROJECT_NAME, SECRETS_FILE, SERVER_DIR, adminCall, ask, die, readJson, readSecrets, requireToken, supabase, writeJson } from "./ortak.mjs";
import { legacyImportPayload } from "./eski-hesaplar.mjs";

const REGION = "eu-central-1"; // Frankfurt: Türkiye'ye en yakın bölgelerden
const SOURCES = ["main.js", "index.js", "db.js", "names.js", "crypto.js", "mail.js"];
const step = (n, text) => console.log("\n[" + n + "/6] " + text);

async function waitFor(label, check) {
  const until = Date.now() + Number(process.env.ODIUM_READY_TIMEOUT_MS || 8 * 60 * 1000);
  let last = "";
  process.stdout.write(label);
  while (Date.now() < until) {
    try {
      const r = await check();
      if (r === true) { console.log(" hazır."); return; }
      last = String(r);
    } catch (e) { last = e.message; }
    process.stdout.write(".");
    await new Promise((r) => setTimeout(r, Number(process.env.ODIUM_POLL_MS || 4000)));
  }
  die(label + ": yanıt alınamadı (" + last + "). Birkaç dakika sonra 'npm run kur' komutunu tekrar çalıştır.");
}

console.log("Odium hesap sunucusu kurulumu");
const secrets = readSecrets();

step(1, "Supabase hesabı");
await requireToken();
const projects = await supabase("GET", "/v1/projects");

step(2, "Proje ve veritabanı");
// Hangi proje: elle seçilen (ODIUM_SUPABASE_PROJECT), daha önce kurulan ya da paneldeki adresin projesi.
const known = process.env.ODIUM_SUPABASE_PROJECT || secrets.ref ||
  (/^https:\/\/([a-z0-9]+)\.supabase\.co\//.exec(readJson(path.join(PANEL_DIR, "installer", "version.json"), {}).authUrl || "") || [])[1];
let project = known ? projects.find((p) => p.ref === known || p.name === known) : projects.find((p) => p.name === PROJECT_NAME && p.status !== "REMOVED");
if (known && !project) die("Bu Supabase hesabında '" + known + "' projesi yok. Paneli kuran hesabın anahtarını kullan; yeni bir sunucu istiyorsan ODIUM_SUPABASE_PROJECT ile bu hesaptaki bir projeyi seç.");
if (!project) {
  const orgs = await supabase("GET", "/v1/organizations");
  if (!orgs.length) die("Supabase hesabında organizasyon yok. https://supabase.com/dashboard adresine bir kez girip oluştur.");
  let org = orgs.find((o) => [o.slug, o.id, o.name].includes(process.env.ODIUM_SUPABASE_ORG)) || (orgs.length === 1 ? orgs[0] : null);
  if (!org) {
    orgs.forEach((o, i) => console.log("  " + (i + 1) + ") " + o.name));
    org = orgs[Number(await ask("Hangi organizasyon? (numara): ")) - 1];
    if (!org) die("Birden çok organizasyon var. ODIUM_SUPABASE_ORG ortam değişkeniyle birini seç.");
  }
  secrets.dbPassword = randomBytes(24).toString("base64url");
  writeJson(SECRETS_FILE, secrets, 0o600);
  project = await supabase("POST", "/v1/projects", {
    name: PROJECT_NAME, organization_slug: org.slug || org.id, db_pass: secrets.dbPassword, region_selection: { type: "specific", code: REGION }
  });
  console.log("Proje açıldı: " + PROJECT_NAME);
}
const ref = project.ref || project.id;
const at = "/v1/projects/" + ref;
await waitFor("Proje bekleniyor", async () => {
  const p = await supabase("GET", at);
  if (p.status === "INACTIVE") die("Proje duraklatılmış. https://supabase.com/dashboard/project/" + ref + " adresinden 'Restore' ile aç, sonra komutu tekrarla.");
  return p.status === "ACTIVE_HEALTHY" || p.status;
});
await waitFor("Tablolar kuruluyor", async () => { await supabase("POST", at + "/database/query", { query: readFileSync(path.join(SERVER_DIR, "schema.sql"), "utf8") }); return true; });

step(3, "Güvenlik anahtarları");
const remote = (await supabase("GET", at + "/secrets")).map((s) => s.name);
const put = [];
if (!remote.includes("PEPPER")) {
  // Kayıpsa bütün şifreler geçersiz olur; bu yüzden var olanın üzerine asla yazılmaz.
  secrets.pepper = secrets.pepper || randomBytes(32).toString("base64url");
  put.push({ name: "PEPPER", value: secrets.pepper });
}
if (!remote.includes("ADMIN_KEY") || !secrets.adminKey) {
  secrets.adminKey = randomBytes(32).toString("base64url");
  put.push({ name: "ADMIN_KEY", value: secrets.adminKey });
}
const url = process.env.ODIUM_FUNCTION_URL || "https://" + ref + ".supabase.co/functions/v1/" + FUNCTION_NAME;
secrets.url = url;
secrets.ref = ref;
writeJson(SECRETS_FILE, secrets, 0o600);
if (put.length) await supabase("POST", at + "/secrets", put);
console.log("Yönetici anahtarı: " + SECRETS_FILE + "  (kimseyle paylaşma, git'e girmez)");

step(4, "Sunucu yayınlanıyor");
const form = new FormData();
// verify_jwt kapalı: oturumları sunucunun kendisi denetler, panelde Supabase anahtarı bulunmaz.
form.append("metadata", JSON.stringify({ name: FUNCTION_NAME, entrypoint_path: "main.js", verify_jwt: false }));
for (const f of SOURCES) form.append("file", new Blob([readFileSync(path.join(SERVER_DIR, "src", f))], { type: "application/javascript" }), f);
await supabase("POST", at + "/functions/deploy?slug=" + FUNCTION_NAME, form);
await waitFor("Sunucu bekleniyor", async () => {
  const data = await (await fetch(url + "/v1/status", { signal: AbortSignal.timeout(15000) })).json();
  return (data.ok && data.service === "odium-hesap") || data.message || "beklenmeyen yanıt";
});
await waitFor("Yönetici anahtarı deneniyor", async () => { await adminCall(url, secrets.adminKey, "users", {}); return true; });

step(5, "Eski hesaplar ve davet kodu");
const legacy = legacyImportPayload();
if (legacy.users.length) {
  const r = await adminCall(url, secrets.adminKey, "import", legacy);
  console.log("v2 hesapları: " + r.added + " aktarıldı, " + r.skipped + " zaten vardı. Herkes ilk girişte kendi kullanıcı adını ve şifresini belirleyecek.");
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
 (Tek kişiliktir. Yeni kişiler için: npm run yonet -- davet "Ad")
=====================================================
E-postayla kurtarmayı açmak için: npm run eposta
Yayın adımları: AU-Dub-Panel/YAYINLAMA.md
`);
