// Testler sunucunun kendisini gerçek Postgres (PGlite) üzerinde çalıştırır ve panelin kendi auth.js'iyle konuşur.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import vm from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import postgres from "postgres";
import { createDb, PG_OPTIONS } from "../src/db.js";
import { serve } from "../src/index.js";

const at = (p) => new URL(p, import.meta.url);
export const ADMIN_KEY = "test-yonetici-anahtari-0123456789";
const realFetch = globalThis.fetch;

export async function startServer(extra = {}) {
  const mails = [];
  // E-posta servislerinin yerine geçer.
  globalThis.fetch = async (url, init) => {
    if (!/^https:\/\/api\.(brevo|resend)\.com\//.test(String(url))) return realFetch(url, init);
    mails.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response("{}");
  };
  const pg = await PGlite.create();
  const schema = readFileSync(at("../schema.sql"), "utf8");
  await pg.exec(schema);
  await pg.exec(schema); // tekrar çalıştırmak güvenli olmalı
  const socket = new PGLiteSocketServer({ db: pg, port: 0, host: "127.0.0.1" });
  const port = new Promise((r) => socket.addEventListener("listening", (e) => r(e.detail.port)));
  await socket.start();
  const sql = postgres({ ...PG_OPTIONS, host: "127.0.0.1", port: await port, user: "postgres", database: "postgres", idle_timeout: 0 });
  const db = createDb(sql);
  const env = { DB: db, PEPPER: "test-pepper", ADMIN_KEY, ...extra };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const front = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await serve(new Request("http://yerel/odium-hesap" + req.url, {
      method: req.method, headers: Object.entries(req.headers).filter(([k]) => /^(authorization|content-type|x-forwarded-for|cf-connecting-ip)$/.test(k)),
      body: chunks.length ? Buffer.concat(chunks) : undefined
    }), env, ctx);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  return {
    url: "http://127.0.0.1:" + front.address().port, db, mails,
    settled: async () => { while (pending.length) await pending.shift(); },
    stop: async () => { front.close(); front.closeAllConnections(); await sql.end({ timeout: 1 }); await socket.stop(); await pg.close(); }
  };
}

export async function admin(url, name, body, key = ADMIN_KEY) {
  const res = await realFetch(url + "/v1/admin/" + name, { method: "POST", headers: { Authorization: "Admin " + key }, body: JSON.stringify(body || {}) });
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
