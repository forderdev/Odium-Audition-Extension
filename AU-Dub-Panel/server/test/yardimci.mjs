// Testler Worker'ı gerçek workerd + yerel D1 üzerinde çalıştırır ve panelin kendi auth.js'iyle konuşur.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { Miniflare, Response } from "miniflare";

const at = (p) => new URL(p, import.meta.url);
export const ADMIN_KEY = "test-yonetici-anahtari-0123456789";

export async function startServer(extra = {}) {
  const mails = [];
  // E-posta servislerinin yerine geçen sahte uç.
  const src = (name) => ({ type: "esm", contents: readFileSync(at("../src/" + name), "utf8") });
  const secrets = { PEPPER: "test-pepper", ADMIN_KEY, ...extra };
  const mf = new Miniflare({
    workers: [{
      config: {
        name: "odium-hesap",
        compatibilityDate: "2026-06-01",
        manifest: { mainModule: "index.js", modules: Object.fromEntries(["index.js", "names.js", "crypto.js", "mail.js"].map((n) => [n, src(n)])) },
        env: { DB: { type: "d1", id: "test" }, ...Object.fromEntries(Object.entries(secrets).map(([k, value]) => [k, { type: "text", value }])) }
      },
      dev: { outboundService: { type: "fetcher", handler: async (req) => { mails.push({ url: req.url, body: await req.json() }); return new Response("{}"); } } }
    }]
  });
  const url = (await mf.ready).origin;
  const db = await mf.getD1Database("DB");
  const sql = readFileSync(at("../migrations/0001_init.sql"), "utf8").replace(/--.*$/gm, "");
  for (const stmt of sql.split(";").map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  return { url, db, mails, stop: () => mf.dispose() };
}

export async function admin(url, name, body, key = ADMIN_KEY) {
  const res = await fetch(url + "/v1/admin/" + name, { method: "POST", headers: { Authorization: "Admin " + key }, body: JSON.stringify(body || {}) });
  return { status: res.status, ...(await res.json()) };
}

class Storage {
  constructor() { this.map = new Map(); }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(k, String(v)); }
  removeItem(k) { this.map.delete(k); }
}

// Panelin auth.js'i, bir "bilgisayar" olarak. Aynı storage ile yeniden açılırsa panel yeniden başlamış sayılır.
export function openPanel(url, storage = { local: new Storage(), session: new Storage() }, opts = {}) {
  const window = {
    OdiumConfig: { authUrl: url }, require: opts.noNode ? undefined : createRequire(import.meta.url), crypto: globalThis.crypto,
    localStorage: storage.local, sessionStorage: storage.session
  };
  const context = vm.createContext({
    window, fetch, btoa, TextEncoder, AbortController, setTimeout, clearTimeout, Date: opts.Date || Date,
    localStorage: storage.local, sessionStorage: storage.session, Promise, JSON, Error, Uint8Array
  });
  vm.runInContext(readFileSync(at("../../client/js/auth.js"), "utf8"), context);
  return { auth: window.OdiumAuth, storage };
}
