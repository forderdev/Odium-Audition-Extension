import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deriveKey } from "../scripts/ortak.mjs";
import { admin, openPanel, startServer } from "./yardimci.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(here, "..");
const enc = (shift, text) => [...text].map((c) => c.charCodeAt(0) + shift).join(", ");
const git = (cwd, ...args) => { const r = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };

// v2'nin dağıtılmış hesap biçimini taklit eden, sonra silinmiş küçük bir depo.
function legacyRepo(dir) {
  const js = path.join(dir, "AU-Dub-Panel", "client", "js");
  fs.mkdirSync(path.join(js, "auth"), { recursive: true });
  fs.mkdirSync(path.join(dir, "AU-Dub-Panel", "installer"));
  fs.writeFileSync(path.join(js, "auth", "a01.js"), `(function (global) {\n  (global.__odiumAuthAccounts = global.__odiumAuthAccounts || []).push({\n    order: 110,\n    shift: 5,\n    u: [${enc(5, "Ayşe Şen")}],\n    p: [${enc(5, "ayse1234")}]\n  });\n})(window);`);
  fs.writeFileSync(path.join(js, "authGate.js"), "// kapı");
  fs.writeFileSync(path.join(js, "app.js"), `(window.__odiumAuthShards = window.__odiumAuthShards || []).push({ order: 30, shift: 7, u: [${enc(7, "um")}], p: [${enc(7, "34")}] });`);
  fs.writeFileSync(path.join(js, "projectStore.js"), `(global.__odiumAuthShards = global.__odiumAuthShards || []).push({ order: 10, shift: 9, u: [${enc(9, "odi")}], p: [${enc(9, "sifre12")}] });`);
  git(dir, "init", "-q"); git(dir, "add", "."); git(dir, "commit", "-qm", "v2");
  fs.rmSync(path.join(js, "auth"), { recursive: true }); fs.rmSync(path.join(js, "authGate.js"));
  fs.writeFileSync(path.join(js, "app.js"), "// v3"); fs.writeFileSync(path.join(js, "projectStore.js"), "// v3");
  fs.writeFileSync(path.join(js, "config.js"), 'window.OdiumConfig = {\n  authUrl: "",\n};\n');
  for (const f of ["version.json", "installer/version.json"]) fs.writeFileSync(path.join(dir, "AU-Dub-Panel", f), JSON.stringify({ version: "2.0", setupUrl: "https://x/y.exe", notes: "Türkçe" }));
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "v3");
  return path.join(dir, "AU-Dub-Panel");
}

test("npm run kur: sıfırdan kurar, eski hesapları taşır, paneli bağlar; ikinci çalıştırma hiçbir şeyi bozmaz", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "odium-kur-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const panel = legacyRepo(path.join(dir, "repo"));
  const stateFile = path.join(dir, "state.json");
  const state = () => JSON.parse(fs.readFileSync(stateFile, "utf8"));

  // Gerçek Cloudflare gibi: anahtarlar yazılana kadar "hazır değil", sonra gerçek Worker'a aktarır.
  let worker = null;
  const front = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const secrets = state().secrets;
    if (!worker && secrets.PEPPER && secrets.ADMIN_KEY) worker = await startServer({ PEPPER: secrets.PEPPER, ADMIN_KEY: secrets.ADMIN_KEY });
    if (!worker) { res.writeHead(503); res.end(JSON.stringify({ ok: false, code: "NOT_READY", message: "hazır değil" })); return; }
    const r = await fetch(worker.url + req.url, { method: req.method, headers: { authorization: req.headers.authorization || "" }, body: chunks.length ? Buffer.concat(chunks) : undefined });
    res.writeHead(r.status); res.end(await r.text());
  });
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  t.after(async () => { front.close(); front.closeAllConnections(); if (worker) await worker.stop(); });
  const url = "http://127.0.0.1:" + front.address().port;

  fs.writeFileSync(stateFile, JSON.stringify({ calls: [], dbs: [], secrets: {}, loggedIn: false, url }));
  const toml = path.join(dir, "wrangler.toml");
  fs.copyFileSync(path.join(serverDir, "wrangler.toml"), toml);
  const env = { ...process.env, FAKE_STATE: stateFile, ODIUM_WRANGLER: path.join(here, "sahte-wrangler.cjs"), ODIUM_PANEL_DIR: panel, ODIUM_SECRETS_FILE: path.join(dir, "gizli.json"), ODIUM_WRANGLER_TOML: toml, ODIUM_READY_TIMEOUT_MS: "15000" };
  const run = (script, ...args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(serverDir, "scripts", script), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
    c.on("close", (code) => resolve({ code, out }));
  });

  const first = await run("kur.mjs");
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /2 aktarıldı/);
  assert.ok(!first.out.includes("ayse1234"), "şifre ekrana basılmaz");
  assert.match(fs.readFileSync(toml, "utf8"), /database_id = "11111111-2222-3333-4444-555555555555"/);
  assert.match(fs.readFileSync(path.join(panel, "client/js/config.js"), "utf8"), new RegExp('authUrl: "' + url + '"'));
  const manifest = JSON.parse(fs.readFileSync(path.join(panel, "version.json"), "utf8"));
  assert.deepEqual(manifest, { version: "2.0", setupUrl: "https://x/y.exe", notes: "Türkçe", authUrl: url }, "sürüm değişmez, yalnızca adres eklenir");
  assert.equal(state().calls.filter((c) => c === "login").length, 1);

  for (const [u, p] of [["ayşe şen", "ayse1234"], ["odium", "sifre1234"]]) {
    const setup = await openPanel(url).auth.login(u, p, true);
    assert.equal(setup.mustChange, true, u);
  }
  const before = state().secrets;
  const second = await run("kur.mjs");
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, /0 aktarıldı, 2 zaten vardı/);
  assert.deepEqual(state().secrets, before, "anahtarlar korunur");
  assert.equal(state().calls.filter((c) => c.startsWith("d1 create")).length, 1);

  // Başka bilgisayardan (.gizli.json yok): yönetici anahtarı yenilenir, PEPPER'a dokunulmaz.
  const list = await run("yonet.mjs", "liste");
  assert.match(list.out, /ilk girişini bekliyor/);
  const kurtar = await run("yonet.mjs", "kurtar", "ayşe şen");
  const recovery = /kodu: (\S+)/.exec(kurtar.out)[1];
  await openPanel(url).auth.resetWithRecovery("Ayşe Şen", recovery, "yeni-sifre-1", true);
  assert.equal((await run("yonet.mjs", "kurtar", "yok böyle")).code, 1);
});

test("bu deponun gerçek git geçmişinden v2 hesapları okunabiliyor", async (t) => {
  const { readLegacyAccounts } = await import("../scripts/eski-hesaplar.mjs");
  const list = readLegacyAccounts();
  if (!list.length) return t.skip("geçmiş yok (sığ kopya)");
  assert.ok(list.length >= 20, "beklenen en az 20, bulunan " + list.length);
  for (const a of list) assert.ok(a.username.trim() && a.password && !/[\u0000-\u001f\ufffd]/.test(a.username + a.password));
  assert.equal(new Set(list.map((a) => openPanel("http://127.0.0.1:9").auth.usernameKey(a.username))).size, list.length, "ad çakışması yok");
});
