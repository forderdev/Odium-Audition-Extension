// Kurulum ve yönetim betiklerinin ortak parçaları.
import { spawnSync } from "node:child_process";
import { pbkdf2Sync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { usernameKey } from "../src/names.js";

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PANEL_DIR = process.env.ODIUM_PANEL_DIR || path.resolve(SERVER_DIR, "..");
export const SECRETS_FILE = process.env.ODIUM_SECRETS_FILE || path.join(SERVER_DIR, ".gizli.json");
export const WRANGLER_TOML = process.env.ODIUM_WRANGLER_TOML || path.join(SERVER_DIR, "wrangler.toml");
export const DB_NAME = "odium-hesap";

export function readJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}
export function writeJson(file, value, mode) {
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n", mode ? { mode } : undefined);
}
export function readSecrets() { return readJson(SECRETS_FILE, {}); }

export function die(message) {
  console.error("\nHATA: " + message + "\n");
  process.exit(1);
}

// wrangler'ı doğrudan node ile çalıştırır (Windows'ta npx.cmd sorunları olmasın).
// input verilirse stdin'den yollanır; capture true ise çıktı döner, değilse ekrana akar.
export function wrangler(args, { input, capture, allowFail, env } = {}) {
  const bin = process.env.ODIUM_WRANGLER || createRequire(import.meta.url).resolve("wrangler/bin/wrangler.js");
  const r = spawnSync(process.execPath, [bin, ...args], {
    cwd: SERVER_DIR,
    input,
    encoding: "utf8",
    env: { ...process.env, ...env },
    stdio: [input === undefined ? "inherit" : "pipe", capture ? "pipe" : "inherit", capture ? "pipe" : "inherit"]
  });
  if (r.error) throw r.error;
  if (r.status !== 0 && !allowFail) {
    if (capture) console.error((r.stdout || "") + (r.stderr || ""));
    die("Cloudflare komutu başarısız oldu: wrangler " + args.join(" "));
  }
  return { status: r.status, out: String(r.stdout || ""), err: String(r.stderr || "") };
}

// Panelin (client/js/auth.js) türettiği anahtarın aynısı.
export function deriveKey(username, password) {
  return pbkdf2Sync(String(password).normalize("NFKC"), "odium-audition/v1|" + usernameKey(username), 310000, 32, "sha256").toString("base64url");
}

export async function adminCall(url, adminKey, name, body) {
  const res = await fetch(url.replace(/\/+$/, "") + "/v1/admin/" + name, {
    method: "POST",
    headers: { Authorization: "Admin " + adminKey, "Content-Type": "application/json" },
    body: JSON.stringify(body || {})
  });
  const data = await res.json().catch(() => ({ ok: false, message: "HTTP " + res.status }));
  if (!data.ok) throw new Error(data.message || "HTTP " + res.status);
  return data;
}
