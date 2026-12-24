// Odium Audition Plugin hesap sunucusu (Cloudflare Worker + D1).
//
// Şifre panelden hiç çıkmaz: panel PBKDF2 ile bir anahtar türetir ve onu yollar (pahalı kısım
// kullanıcının bilgisayarında kalır, ücretsiz planın 10 ms işlemci sınırı aşılmaz). Sunucu bu
// anahtarı kullanıcıya özel tuz ve yalnızca sunucuda duran PEPPER ile karmalayıp saklar:
// veritabanı tek başına sızsa şifre denemeye yetmez.

import { usernameKey, usernameProblem } from "./names.js";
import { digitCode, hmac, normalizeCode, randomBytes, readableCode, sameHash, sha256, toBase64Url } from "./crypto.js";
import { mailEnabled, sendMail } from "./mail.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const REMEMBER_TTL = 180 * DAY;
const SHORT_TTL = 2 * DAY;
const SETUP_TTL = 20 * MINUTE;
const LEGACY_CLAIM_WINDOW = 45 * DAY; // aktarılan eski hesabın eski şifreyle açılabileceği süre
const EMAIL_CODE_TTL = 20 * MINUTE;
const MAX_BODY = 512 * 1024;

const CORS = {
  "Access-Control-Allow-Origin": "*", // çerez yok, yetki yalnızca Authorization başlığında
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400"
};

class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra || {};
  }
}

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS }
  });
}

/* ------------------------------ yardımcılar ------------------------------ */

function requireKey(value, field) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new ApiError(400, "BAD_REQUEST", "Şifre verisi geçersiz (" + field + "). Paneli güncelle.");
  }
  return value;
}

function cleanEmail(value) {
  const email = String(value == null ? "" : value).trim();
  if (!email) return null;
  if (email.length > 254 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) {
    throw new ApiError(400, "BAD_EMAIL", "E-posta adresi geçerli görünmüyor.");
  }
  return email;
}

function passHash(env, salt, key) {
  return hmac(env.PEPPER, "pass|" + salt + "|" + key);
}

function codeHash(env, userId, kind, code) {
  return hmac(env.PEPPER, kind + "|" + userId + "|" + normalizeCode(code));
}

// Deneme sayacı: pencere içinde `max` denemeden sonra 429.
async function hit(env, key, max, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare(
    "INSERT INTO limits (key, count, reset_at) VALUES (?1, 1, ?2) ON CONFLICT(key) DO UPDATE SET " +
    "count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END, " +
    "reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END RETURNING count, reset_at"
  ).bind(key, now + windowMs, now).first();
  if (row.count > max) {
    const minutes = Math.max(1, Math.ceil((row.reset_at - now) / MINUTE));
    throw new ApiError(429, "TOO_MANY", "Çok fazla deneme yapıldı. " + minutes + " dakika sonra tekrar dene.", { retryMinutes: minutes });
  }
}

function clearHits(env, key) {
  return env.DB.prepare("DELETE FROM limits WHERE key = ?1").bind(key).run();
}

async function setting(env, key, fallback) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?1").bind(key).first();
  return row ? row.value : fallback;
}

function setSetting(env, key, value) {
  return env.DB.prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2").bind(key, value).run();
}

function findUser(env, username) {
  return env.DB.prepare("SELECT * FROM users WHERE username_key = ?1").bind(usernameKey(username)).first();
}

function publicUser(user) {
  return { username: user.username, email: user.email || "", hasRecovery: !!user.recovery_hash, createdAt: user.created_at };
}

async function openSession(env, userId, ttl, scope) {
  const token = toBase64Url(randomBytes(32));
  const now = Date.now();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, scope, created_at, expires_at, ttl) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
    .bind(await sha256(token), userId, scope || "full", now, now + ttl, ttl).run();
  return token;
}

async function requireSession(req, env, allowSetup) {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get("Authorization") || "");
  const expired = () => new ApiError(401, "SESSION_EXPIRED", "Oturumun kapanmış. Yeniden giriş yap.");
  if (!m) throw expired();
  const tokenHash = await sha256(m[1]);
  const row = await env.DB.prepare(
    "SELECT u.*, s.scope AS s_scope, s.expires_at AS s_expires, s.ttl AS s_ttl FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1"
  ).bind(tokenHash).first();
  if (!row || row.s_expires <= Date.now()) throw expired();
  if (row.disabled) throw new ApiError(403, "ACCOUNT_DISABLED", "Bu hesap kapatılmış. Stüdyo yöneticisine yaz.");
  if (row.s_scope === "setup" && !allowSetup) throw new ApiError(403, "MUST_CHANGE", "Önce yeni şifreni belirle.");
  return { user: row, tokenHash };
}

async function verifyKey(env, user, key) {
  // Olmayan kullanıcıda da aynı iş yapılır: yanıt süresi hesabın varlığını ele vermesin.
  const hash = await passHash(env, user ? user.salt : "yok", key);
  return !!user && sameHash(hash, user.pass_hash);
}

// Yeni şifre + yeni kurtarma kodu yazar, bütün eski oturumları kapatır, yeni oturum açar.
async function replaceCredentials(env, user, newKey, remember) {
  const salt = toBase64Url(randomBytes(16));
  const recoveryCode = readableCode(4, 4);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET salt = ?2, pass_hash = ?3, recovery_hash = ?4, must_change = 0, last_login_at = ?5 WHERE id = ?1")
      .bind(user.id, salt, await passHash(env, salt, newKey), await codeHash(env, user.id, "recovery", recoveryCode), Date.now()),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(user.id),
    env.DB.prepare("DELETE FROM email_codes WHERE user_id = ?1").bind(user.id)
  ]);
  const token = await openSession(env, user.id, remember ? REMEMBER_TTL : SHORT_TTL);
  return { ok: true, token, recoveryCode, user: { ...publicUser(user), hasRecovery: true } };
}

/* ------------------------------ uç noktalar ------------------------------ */

async function status({ env }) {
  return {
    ok: true,
    service: "odium-hesap",
    version: "3.0",
    mail: mailEnabled(env),
    registration: await setting(env, "registration", "davetli")
  };
}

async function register({ env, body, ip }) {
  await hit(env, "register:" + ip, 20, HOUR);
  const mode = await setting(env, "registration", "davetli");
  if (mode === "kapali") throw new ApiError(403, "REGISTRATION_CLOSED", "Yeni kayıt şu an kapalı. Stüdyo yöneticisine yaz.");
  if (mode !== "acik") {
    const invite = await setting(env, "invite_code", "");
    if (!invite || !sameHash(await sha256(normalizeCode(body.inviteCode)), await sha256(normalizeCode(invite)))) {
      throw new ApiError(403, "BAD_INVITE", "Davet kodu yanlış. Kodu stüdyo yöneticisinden iste.");
    }
  }
  const problem = usernameProblem(body.username);
  if (problem) throw new ApiError(400, "BAD_USERNAME", problem);
  const key = requireKey(body.key, "key");
  const email = cleanEmail(body.email);

  const taken = () => new ApiError(409, "USERNAME_TAKEN", "Bu kullanıcı adı alınmış. Başka bir ad dene.");
  let user = await findUser(env, body.username);
  if (user && user.disabled) throw taken();
  if (user && !user.must_change) throw taken();
  if (user) {
    // v2'den aktarılmış ama hiç sahiplenilmemiş hesap: davet kodu olan sahibi alabilir.
    await env.DB.prepare("UPDATE users SET email = ?2 WHERE id = ?1").bind(user.id, email).run();
    user.email = email;
  } else {
    user = {
      id: crypto.randomUUID(),
      username: String(body.username).normalize("NFKC").trim().replace(/\s+/g, " "),
      email,
      created_at: Date.now()
    };
    // must_change = 1 ile açılır; şifre bir sonraki adımda yazılır. Araya hata girerse ad kilitli kalmaz.
    try {
      await env.DB.prepare("INSERT INTO users (id, username, username_key, salt, pass_hash, email, must_change, created_at) VALUES (?1, ?2, ?3, '-', '-', ?4, 1, ?5)")
        .bind(user.id, user.username, usernameKey(user.username), email, user.created_at).run();
    } catch (e) {
      if (/UNIQUE/i.test(String(e && e.message))) throw taken();
      throw e;
    }
  }
  return replaceCredentials(env, user, key, body.remember);
}

async function login({ env, body, ip }) {
  const key = requireKey(body.key, "key");
  const name = usernameKey(body.username);
  const pairLimit = "login:" + ip + ":" + (await sha256(name)).slice(0, 22);
  await hit(env, pairLimit, 8, 10 * MINUTE);
  await hit(env, "login:" + ip, 80, 10 * MINUTE);

  const user = await findUser(env, body.username);
  if (!(await verifyKey(env, user, key))) throw new ApiError(401, "BAD_LOGIN", "Kullanıcı adı ya da şifre yanlış.");
  if (user.disabled) throw new ApiError(403, "ACCOUNT_DISABLED", "Bu hesap kapatılmış. Stüdyo yöneticisine yaz.");
  await clearHits(env, pairLimit);

  if (user.must_change) {
    if (Date.now() - user.created_at > LEGACY_CLAIM_WINDOW) {
      throw new ApiError(403, "LEGACY_EXPIRED", "Eski şifreyle geçiş süresi doldu. Aynı kullanıcı adıyla ve davet koduyla yeniden kayıt ol.");
    }
    return { ok: true, mustChange: true, token: await openSession(env, user.id, SETUP_TTL, "setup"), user: publicUser(user) };
  }
  await env.DB.prepare("UPDATE users SET last_login_at = ?2 WHERE id = ?1").bind(user.id, Date.now()).run();
  return { ok: true, token: await openSession(env, user.id, body.remember ? REMEMBER_TTL : SHORT_TTL), user: publicUser(user) };
}

async function me({ req, env }) {
  const { user, tokenHash } = await requireSession(req, env);
  // Kullanılan oturum uzar; ömrünün yarısı geçmeden veritabanına yazılmaz.
  if (user.s_expires - Date.now() < user.s_ttl / 2) {
    await env.DB.prepare("UPDATE sessions SET expires_at = ?2 WHERE token_hash = ?1").bind(tokenHash, Date.now() + user.s_ttl).run();
  }
  return { ok: true, user: publicUser(user) };
}

async function logout({ req, env }) {
  const { tokenHash } = await requireSession(req, env, true);
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?1").bind(tokenHash).run();
  return { ok: true };
}

async function confirmPassword(env, user, key) {
  const limit = "confirm:" + user.id;
  await hit(env, limit, 10, 10 * MINUTE);
  if (!(await verifyKey(env, user, requireKey(key, "currentKey")))) throw new ApiError(403, "BAD_PASSWORD", "Şu anki şifren yanlış.");
  await clearHits(env, limit);
}

async function changePassword({ req, env, body }) {
  const { user } = await requireSession(req, env, true);
  const newKey = requireKey(body.newKey, "newKey");
  if (user.must_change) {
    if (await verifyKey(env, user, newKey)) throw new ApiError(400, "SAME_PASSWORD", "Eski şifreni kullanamazsın. Yeni bir şifre belirle.");
    const email = cleanEmail(body.email);
    if (email) {
      await env.DB.prepare("UPDATE users SET email = ?2 WHERE id = ?1").bind(user.id, email).run();
      user.email = email;
    }
  } else {
    await confirmPassword(env, user, body.currentKey);
  }
  return replaceCredentials(env, user, newKey, body.remember);
}

async function changeEmail({ req, env, body }) {
  const { user } = await requireSession(req, env);
  await confirmPassword(env, user, body.currentKey);
  const email = cleanEmail(body.email);
  await env.DB.prepare("UPDATE users SET email = ?2 WHERE id = ?1").bind(user.id, email).run();
  return { ok: true, user: publicUser({ ...user, email }) };
}

async function newRecoveryCode({ req, env, body }) {
  const { user } = await requireSession(req, env);
  await confirmPassword(env, user, body.currentKey);
  const recoveryCode = readableCode(4, 4);
  await env.DB.prepare("UPDATE users SET recovery_hash = ?2 WHERE id = ?1")
    .bind(user.id, await codeHash(env, user.id, "recovery", recoveryCode)).run();
  return { ok: true, recoveryCode };
}

async function resetWithRecovery({ env, body, ip }) {
  await hit(env, "reset:" + ip, 20, HOUR);
  const newKey = requireKey(body.newKey, "newKey");
  const user = await findUser(env, body.username);
  const hash = await codeHash(env, user ? user.id : "yok", "recovery", body.recoveryCode);
  if (!user || user.disabled || !user.recovery_hash || !sameHash(hash, user.recovery_hash)) {
    throw new ApiError(403, "BAD_RECOVERY", "Kullanıcı adı ya da kurtarma kodu yanlış.");
  }
  return replaceCredentials(env, user, newKey, body.remember);
}

async function requestEmailCode({ env, ctx, body, ip }) {
  if (!mailEnabled(env)) throw new ApiError(501, "MAIL_OFF", "Bu sunucuda e-posta ile sıfırlama kapalı. Kurtarma kodunu kullan.");
  await hit(env, "mail:" + ip, 10, HOUR);
  const user = await findUser(env, body.username);
  if (user && user.email && !user.disabled) {
    // Hesaba özel sınır sessizce uygulanır: hata dönmek hesabın varlığını ele verirdi.
    try { await hit(env, "mail-user:" + user.id, 4, HOUR); } catch (e) { return { ok: true }; }
    const code = digitCode(8);
    await env.DB.prepare(
      "INSERT INTO email_codes (user_id, code_hash, expires_at, attempts) VALUES (?1, ?2, ?3, 0) ON CONFLICT(user_id) DO UPDATE SET code_hash = ?2, expires_at = ?3, attempts = 0"
    ).bind(user.id, await codeHash(env, user.id, "email", code), Date.now() + EMAIL_CODE_TTL).run();
    const text = "Merhaba " + user.username + ",\n\nOdium Audition Plugin şifre sıfırlama kodun: " + code +
      "\n\nKod 20 dakika geçerli. Bu isteği sen yapmadıysan bu e-postayı yok say; şifren değişmedi.\n\nOdium Stüdyo";
    // Yanıt gönderimi beklemez: süre farkı hesabın varlığını ele vermesin.
    ctx.waitUntil(sendMail(env, user.email, "Şifre sıfırlama kodun: " + code, text).catch((e) => console.error(e.message)));
  }
  return { ok: true };
}

async function resetWithEmailCode({ env, body, ip }) {
  await hit(env, "reset:" + ip, 20, HOUR);
  const newKey = requireKey(body.newKey, "newKey");
  const bad = () => new ApiError(403, "BAD_CODE", "Kod yanlış ya da süresi dolmuş. Yeni kod isteyebilirsin.");
  const user = await findUser(env, body.username);
  if (!user || user.disabled) throw bad();
  // Deneme hakkı önce düşülür: aynı anda gelen istekler 5 deneme sınırını aşamasın.
  const row = await env.DB.prepare("UPDATE email_codes SET attempts = attempts + 1 WHERE user_id = ?1 RETURNING code_hash, expires_at, attempts").bind(user.id).first();
  if (!row || row.expires_at <= Date.now() || row.attempts > 5) throw bad();
  if (!sameHash(await codeHash(env, user.id, "email", body.code), row.code_hash)) throw bad();
  return replaceCredentials(env, user, newKey, body.remember);
}

/* ------------------------------ yönetim ------------------------------ */

async function requireAdmin({ req, env, ip }) {
  const given = /^Admin (.{20,200})$/.exec(req.headers.get("Authorization") || "");
  if (given && sameHash(await sha256(given[1]), await sha256(env.ADMIN_KEY))) return;
  await hit(env, "admin:" + ip, 10, HOUR);
  throw new ApiError(401, "BAD_ADMIN_KEY", "Yönetici anahtarı yanlış.");
}

async function adminTarget({ env, body }) {
  const user = await findUser(env, body.username);
  if (!user) throw new ApiError(404, "NO_USER", "Kullanıcı bulunamadı: " + body.username);
  return user;
}

const admin = {
  async users({ env }) {
    const { results } = await env.DB.prepare(
      "SELECT username, email IS NOT NULL AS has_email, must_change, disabled, created_at, last_login_at FROM users ORDER BY username_key"
    ).all();
    return { ok: true, users: results };
  },
  async invite({ env, body }) {
    if (body.mode) {
      if (!["davetli", "acik", "kapali"].includes(body.mode)) throw new ApiError(400, "BAD_REQUEST", "Kayıt modu davetli, acik ya da kapali olabilir.");
      await setSetting(env, "registration", body.mode);
    }
    if (body.rotate || !(await setting(env, "invite_code", ""))) await setSetting(env, "invite_code", "ODIUM-" + readableCode(2, 4));
    return { ok: true, inviteCode: await setting(env, "invite_code", ""), registration: await setting(env, "registration", "davetli") };
  },
  async recovery(c) {
    const user = await adminTarget(c);
    const recoveryCode = readableCode(4, 4);
    await c.env.DB.prepare("UPDATE users SET recovery_hash = ?2 WHERE id = ?1")
      .bind(user.id, await codeHash(c.env, user.id, "recovery", recoveryCode)).run();
    return { ok: true, username: user.username, recoveryCode };
  },
  async disable(c) {
    const user = await adminTarget(c);
    const off = c.body.disabled ? 1 : 0;
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE users SET disabled = ?2 WHERE id = ?1").bind(user.id, off),
      c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1 AND ?2 = 1").bind(user.id, off)
    ]);
    return { ok: true, username: user.username, disabled: !!off };
  },
  async remove(c) {
    const user = await adminTarget(c);
    await c.env.DB.batch(["sessions", "email_codes"].map((t) => c.env.DB.prepare("DELETE FROM " + t + " WHERE user_id = ?1").bind(user.id))
      .concat(c.env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(user.id)));
    return { ok: true, username: user.username };
  },
  // v2'nin koda gömülü hesapları. Var olan kullanıcıya dokunmaz; tekrar çalıştırmak güvenlidir.
  async import({ env, body }) {
    const list = Array.isArray(body.users) ? body.users.slice(0, 500) : [];
    let added = 0;
    for (const u of list) {
      const name = String(u.username || "").normalize("NFKC").trim();
      if (!usernameKey(name) || name.length > 64) continue;
      const salt = toBase64Url(randomBytes(16));
      const r = await env.DB.prepare(
        "INSERT INTO users (id, username, username_key, salt, pass_hash, must_change, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6) ON CONFLICT(username_key) DO NOTHING"
      ).bind(crypto.randomUUID(), name, usernameKey(name), salt, await passHash(env, salt, requireKey(u.key, "key")), Date.now()).run();
      added += r.meta.changes;
    }
    return { ok: true, added, skipped: list.length - added };
  }
};

/* ------------------------------ yönlendirme ------------------------------ */

const ROUTES = {
  "GET /v1/status": status,
  "POST /v1/register": register,
  "POST /v1/login": login,
  "POST /v1/logout": logout,
  "GET /v1/me": me,
  "POST /v1/password": changePassword,
  "POST /v1/email": changeEmail,
  "POST /v1/recovery-code": newRecoveryCode,
  "POST /v1/reset/recovery": resetWithRecovery,
  "POST /v1/reset/email": requestEmailCode,
  "POST /v1/reset/code": resetWithEmailCode
};

async function handle(req, env, ctx) {
  const path = new URL(req.url).pathname.replace(/\/+$/, "");
  if (!env.PEPPER || !env.ADMIN_KEY) throw new ApiError(503, "NOT_READY", "Hesap sunucusunun kurulumu tamamlanmamış.");

  const isAdmin = path.startsWith("/v1/admin/") && req.method === "POST";
  const name = path.slice("/v1/admin/".length);
  const route = isAdmin ? (Object.hasOwn(admin, name) ? admin[name] : null) : ROUTES[req.method + " " + path];
  if (!route) throw new ApiError(404, "NOT_FOUND", "Böyle bir adres yok.");

  // IP'nin kendisi saklanmaz, yalnızca deneme sayacı için karması kullanılır.
  const ip = (await hmac(env.PEPPER, "ip|" + (req.headers.get("CF-Connecting-IP") || "yerel"))).slice(0, 22);
  const c = { req, env, ctx, ip, body: {} };
  if (isAdmin) await requireAdmin(c);
  if (req.method === "POST") {
    const text = await req.text();
    if (text.length > MAX_BODY) throw new ApiError(413, "TOO_LARGE", "İstek çok büyük.");
    try { c.body = text ? JSON.parse(text) : {}; } catch { throw new ApiError(400, "BAD_REQUEST", "İstek okunamadı."); }
    if (!c.body || typeof c.body !== "object") throw new ApiError(400, "BAD_REQUEST", "İstek okunamadı.");
  }
  return route(c);
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    try {
      return json(200, await handle(req, env, ctx));
    } catch (e) {
      if (e instanceof ApiError) return json(e.status, { ok: false, code: e.code, message: e.message, ...e.extra });
      console.error(e && e.stack ? e.stack : e);
      return json(500, { ok: false, code: "SERVER_ERROR", message: "Hesap sunucusunda beklenmeyen bir hata oldu. Biraz sonra tekrar dene." });
    }
  },

  async scheduled(_event, env) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?1").bind(now),
      env.DB.prepare("DELETE FROM email_codes WHERE expires_at <= ?1").bind(now),
      env.DB.prepare("DELETE FROM limits WHERE reset_at <= ?1").bind(now)
    ]);
  }
};
