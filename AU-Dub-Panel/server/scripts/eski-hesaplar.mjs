// v2'nin koda gömülü hesaplarını git geçmişinden okur. Şifreler depoya yeniden yazılmaz ve
// ekrana basılmaz; yalnızca karmalanıp veritabanına gönderilir.
import { spawnSync } from "node:child_process";
import { PANEL_DIR, deriveKey } from "./ortak.mjs";

function git(args) {
  const r = spawnSync("git", ["-C", PANEL_DIR, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

function decode(shift, list) {
  return list.split(",").map((n) => String.fromCharCode(Number(n) - shift)).join("");
}

function parseEntries(source, listName) {
  const re = new RegExp(listName + "[^;]*?\\.push\\(\\s*\\{\\s*order:\\s*(\\d+),\\s*shift:\\s*(\\d+),\\s*u:\\s*\\[([\\d,\\s]+)\\],\\s*p:\\s*\\[([\\d,\\s]+)\\]", "g");
  return [...source.matchAll(re)].map((m) => ({ order: Number(m[1]), u: decode(Number(m[2]), m[3]), p: decode(Number(m[2]), m[4]) }));
}

// Hesapların en son hali: önce şu anki sürüm, yoksa bu dosyaları değiştiren her commit'in bir öncesi.
// (Geçmişte bilerek çıkarılmış hesaplar geri gelmesin diye farklı anlar birleştirilmez.)
export function readLegacyAccounts() {
  const top = (git(["rev-parse", "--show-prefix"]) || "").trim();
  const commits = (git(["log", "--format=%H", "--", "client/js/authGate.js", "client/js/auth", "client/js/projectStore.js"]) || "").split("\n").filter(Boolean);
  let accounts = [];
  let shared = null;
  for (const at of ["HEAD", ...commits.map((c) => c + "^")]) {
    const files = (git(["ls-tree", "-r", "--name-only", "--full-tree", at, top + "client/js/"]) || "").split("\n").filter(Boolean);
    if (!files.length) continue;
    const source = files.map((f) => git(["show", at + ":" + f]) || "").join("\n;\n");
    if (!accounts.length) accounts = parseEntries(source, "__odiumAuthAccounts");
    if (!shared) {
      const shards = parseEntries(source, "__odiumAuthShards").sort((a, b) => a.order - b.order);
      if (shards.length) shared = { u: shards.map((s) => s.u).join(""), p: shards.map((s) => s.p).join("") };
    }
    if (accounts.length && shared) break;
  }
  return (shared ? accounts.concat(shared) : accounts).map((a) => ({ username: a.u, password: a.p }));
}

export function legacyImportPayload() {
  return { users: readLegacyAccounts().map((a) => ({ username: a.username, key: deriveKey(a.username, a.password) })) };
}
