// Kurulum ve yönetim betiklerinin ortak parçaları.
import { pbkdf2Sync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { usernameKey } from "../src/names.js";

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PANEL_DIR = process.env.ODIUM_PANEL_DIR || path.resolve(SERVER_DIR, "..");
export const SECRETS_FILE = process.env.ODIUM_SECRETS_FILE || path.join(SERVER_DIR, ".gizli.json");
export const PROJECT_NAME = "odium-hesap";
export const FUNCTION_NAME = "odium-hesap";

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

export async function ask(question) {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); } finally { rl.close(); }
}

// Supabase yönetim arayüzü. Erişim anahtarı diske yazılmaz.
const API = process.env.ODIUM_SUPABASE_API || "https://api.supabase.com";
let token = process.env.SUPABASE_ACCESS_TOKEN || "";

export async function requireToken() {
  if (!token) {
    console.log("Supabase erişim anahtarı gerekiyor: https://supabase.com/dashboard/account/tokens > Generate new token");
    token = await ask("Anahtar (sbp_ ile başlar): ");
  }
  if (!token) die("Anahtar verilmedi. SUPABASE_ACCESS_TOKEN ortam değişkeniyle de verebilirsin.");
}

export async function supabase(method, route, body, { allowFail } = {}) {
  const form = body instanceof FormData;
  const res = await fetch(API + route, {
    method,
    headers: { Authorization: "Bearer " + token, ...(body && !form ? { "Content-Type": "application/json" } : {}) },
    body: form ? body : body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120000)
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* düz metin yanıt */ }
  if (res.ok) return data;
  if (allowFail) return undefined;
  if (res.status === 401) die("Supabase erişim anahtarı geçersiz. Yenisini al: https://supabase.com/dashboard/account/tokens");
  throw new Error("Supabase " + method + " " + route + " başarısız (HTTP " + res.status + "): " + ((data && data.message) || text).slice(0, 500));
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
