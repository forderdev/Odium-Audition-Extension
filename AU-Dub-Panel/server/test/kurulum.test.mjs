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

  // Sahte Supabase: yönetim arayüzü ile yayınlanan fonksiyon aynı kapıda. Fonksiyon, anahtarlar ve
  // tablolar kurulup kod yüklenene kadar cevap vermez; sonra gerçek sunucuya aktarır.
  const fake = { projects: [], secrets: {}, calls: [], files: null, meta: null, schema: "" };
  let worker = null;
  const front = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const send = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    const route = req.method + " " + req.url.split("?")[0];
    if (req.url.startsWith("/fn/")) {
      if (!fake.files) return send(404, { code: "NOT_FOUND", message: "Requested function was not found" });
      if (!worker) worker = await startServer({ PEPPER: fake.secrets.PEPPER, ADMIN_KEY: fake.secrets.ADMIN_KEY });
      const r = await fetch(worker.url + req.url.slice(3), { method: req.method, headers: { authorization: req.headers.authorization || "" }, body: raw.length ? raw : undefined });
      res.writeHead(r.status); return res.end(await r.text());
    }
    if (req.headers.authorization !== "Bearer sbp_test") return send(401, { message: "Unauthorized" });
    fake.calls.push(route);
    const project = fake.projects[0];
    if (route === "GET /v1/projects") return send(200, fake.projects);
    if (route === "GET /v1/organizations") return send(200, [{ id: "o1", slug: "o1", name: "Stüdyo" }]);
    if (route === "POST /v1/projects") {
      const b = JSON.parse(raw); assert.ok(b.db_pass.length >= 24 && b.organization_slug === "o1");
      fake.projects.push({ ref: "abc", name: b.name, status: "COMING_UP" }); return send(201, fake.projects[0]);
    }
    if (route === "GET /v1/projects/abc") { const now = { ...project }; project.status = "ACTIVE_HEALTHY"; return send(200, now); }
    if (route === "POST /v1/projects/abc/database/query") { fake.schema = JSON.parse(raw).query; return send(201, []); }
    if (route === "GET /v1/projects/abc/secrets") return send(200, Object.keys(fake.secrets).map((name) => ({ name, value: "karma" })));
    if (route === "POST /v1/projects/abc/secrets") { for (const x of JSON.parse(raw)) fake.secrets[x.name] = x.value; return send(201, null); }
    if (route === "POST /v1/projects/abc/functions/deploy") {
      const form = await new Response(raw, { headers: { "Content-Type": req.headers["content-type"] } }).formData();
      fake.meta = JSON.parse(form.get("metadata")); fake.files = form.getAll("file").map((f) => f.name); return send(201, {});
    }
    send(404, { message: route });
  });
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  t.after(async () => { front.close(); front.closeAllConnections(); if (worker) await worker.stop(); });
  const base = "http://127.0.0.1:" + front.address().port;
  const url = base + "/fn";
  const env = { ...process.env, SUPABASE_ACCESS_TOKEN: "sbp_test", ODIUM_SUPABASE_API: base, ODIUM_FUNCTION_URL: url, ODIUM_PANEL_DIR: panel, ODIUM_SECRETS_FILE: path.join(dir, "gizli.json"), ODIUM_READY_TIMEOUT_MS: "15000", ODIUM_POLL_MS: "50" };
  const run = (script, ...args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(serverDir, "scripts", script), ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
    c.on("close", (code) => resolve({ code, out }));
  });

  const first = await run("kur.mjs");
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /2 aktarıldı/);
  assert.ok(!first.out.includes("ayse1234"), "şifre ekrana basılmaz");
  assert.equal(fake.meta.verify_jwt, false);
  for (const f of fake.files) for (const m of fs.readFileSync(path.join(serverDir, "src", f), "utf8").matchAll(/from "\.\/([^"]+)"/g)) assert.ok(fake.files.includes(m[1]), m[1] + " yüklenmeli");
  assert.match(fake.schema, /create schema if not exists odium/);
  assert.match(fs.readFileSync(path.join(panel, "client/js/config.js"), "utf8"), new RegExp('authUrl: "' + url + '"'));
  const manifest = JSON.parse(fs.readFileSync(path.join(panel, "version.json"), "utf8"));
  assert.deepEqual(manifest, { version: "2.0", setupUrl: "https://x/y.exe", notes: "Türkçe", authUrl: url }, "sürüm değişmez, yalnızca adres eklenir");

  for (const [u, p] of [["ayşe şen", "ayse1234"], ["odium", "sifre1234"]]) {
    const setup = await openPanel(url).auth.login(u, p, true);
    assert.equal(setup.mustChange, true, u);
  }
  const before = { ...fake.secrets };
  const second = await run("kur.mjs");
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, /0 aktarıldı, 2 zaten vardı/);
  assert.deepEqual(fake.secrets, before, "anahtarlar korunur");
  assert.equal(fake.calls.filter((c) => c === "POST /v1/projects").length, 1);

  const list = await run("yonet.mjs", "liste");
  assert.match(list.out, /ilk girişini bekliyor/);
  const kurtar = await run("yonet.mjs", "kurtar", "ayşe şen");
  const recovery = /kodu: (\S+)/.exec(kurtar.out)[1];
  await openPanel(url).auth.resetWithRecovery("Ayşe Şen", recovery, "yeni-sifre-1", true);
  assert.equal((await run("yonet.mjs", "kurtar", "yok böyle")).code, 1);
  const olustur = await run("yonet.mjs", "olustur", "Ayşe Şen");
  const temp = /şifre: (\S+)/.exec(olustur.out)[1];
  assert.equal((await openPanel(url).auth.login("Ayşe Şen", temp, true)).mustChange, true);

  // Başka bilgisayardan (.gizli.json yok): yönetici anahtarı yenilenir, PEPPER'a dokunulmaz.
  fs.rmSync(env.ODIUM_SECRETS_FILE);
  const third = spawn(process.execPath, [path.join(serverDir, "scripts", "kur.mjs")], { env: { ...env, ODIUM_READY_TIMEOUT_MS: "1500" }, stdio: "ignore" });
  await new Promise((r) => third.on("close", r));
  assert.equal(fake.secrets.PEPPER, before.PEPPER);
  assert.notEqual(fake.secrets.ADMIN_KEY, before.ADMIN_KEY);
});

test("bu deponun gerçek git geçmişinden v2 hesapları okunabiliyor", async (t) => {
  const { readLegacyAccounts } = await import("../scripts/eski-hesaplar.mjs");
  const list = readLegacyAccounts();
  if (!list.length) return t.skip("geçmiş yok (sığ kopya)");
  assert.ok(list.length >= 20, "beklenen en az 20, bulunan " + list.length);
  for (const a of list) assert.ok(a.username.trim() && a.password && !/[\u0000-\u001f\ufffd]/.test(a.username + a.password));
  assert.equal(new Set(list.map((a) => openPanel("http://127.0.0.1:9").auth.usernameKey(a.username))).size, list.length, "ad çakışması yok");
});
