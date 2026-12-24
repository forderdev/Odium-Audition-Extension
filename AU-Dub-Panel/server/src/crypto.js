const enc = new TextEncoder();

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toBase64Url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256(text) {
  return toBase64Url(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

export async function hmac(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64Url(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

// İki karma aynı uzunluktadır; ilk farkta durmadan karşılaştırır.
export function sameHash(a, b) {
  a = String(a || "");
  b = String(b || "");
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

// Elle yazılacak kodlar: karışan harfler (I, L, O, U) alfabede yok.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function readableCode(groups, size) {
  const bytes = randomBytes(groups * size);
  const out = [];
  for (let g = 0; g < groups; g++) {
    let part = "";
    for (let i = 0; i < size; i++) part += ALPHABET[bytes[g * size + i] & 31];
    out.push(part);
  }
  return out.join("-");
}

// Kullanıcının yazdığı kod: küçük harf, boşluk, O/0 ve I/1 karışıklığı sorun olmasın.
export function normalizeCode(code) {
  return String(code == null ? "" : code)
    .replace(/[ıİ]/g, "I")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
}

export function digitCode(length) {
  let out = "";
  while (out.length < length) {
    const b = randomBytes(1)[0];
    if (b < 250) out += String(b % 10);
  }
  return out;
}
