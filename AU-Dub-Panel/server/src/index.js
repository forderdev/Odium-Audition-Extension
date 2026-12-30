// Odium Audition Plugin hesap sunucusu (Supabase Edge Function + Postgres).
// Giriş noktası main.js; burada yalnızca kurallar var ve testler bunu doğrudan çalıştırır.
//
// Şifre panelden hiç çıkmaz: panel PBKDF2 ile bir anahtar türetir ve onu yollar (pahalı kısım
// kullanıcının bilgisayarında kalır). Sunucu bu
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
const TEMP_PASSWORD_WINDOW = 14 * DAY; // yöneticinin yeniden oluşturduğu hesabın geçici şifresi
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

function cleanName(value) {
  const problem = usernameProblem(value);
  if (problem) throw new ApiError(400, "BAD_USERNAME", problem);
  return String(value).normalize("NFKC").trim().replace(/\s+/g, " ");
}

function nameTaken() {
  return new ApiError(409, "USERNAME_TAKEN", "Bu kullanıcı adı alınmış. Başka bir ad dene.");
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
  const row = await env.DB.one(
    "INSERT INTO odium.limits AS l (key, count, reset_at) VALUES ($1, 1, $2) ON CONFLICT (key) DO UPDATE SET " +
    "count = CASE WHEN l.reset_at <= $3 THEN 1 ELSE l.count + 1 END, " +
    "reset_at = CASE WHEN l.reset_at <= $3 THEN $2 ELSE l.reset_at END RETURNING count, reset_at", [key, now + windowMs, now]);
  if (row.count > max) {
    const minutes = Math.max(1, Math.ceil((row.reset_at - now) / MINUTE));
    throw new ApiError(429, "TOO_MANY", "Çok fazla deneme yapıldı. " + minutes + " dakika sonra tekrar dene.", { retryMinutes: minutes });
  }
}

function clearHits(env, key) {
  return env.DB.run("DELETE FROM odium.limits WHERE key = $1", [key]);
}

async function setting(env, key, fallback) {
  const row = await env.DB.one("SELECT value FROM odium.settings WHERE key = $1", [key]);
  return row ? row.value : fallback;
}

function setSetting(env, key, value) {
  return env.DB.run("INSERT INTO odium.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2", [key, value]);
}

// Süresi dolan oturum, kod ve sayaçlar. Başarılı her girişten sonra, yanıtı bekletmeden çalışır.
function sweep(env) {
  const now = Date.now();
  return env.DB.tx([
    ["DELETE FROM odium.sessions WHERE expires_at <= $1", [now]],
    ["DELETE FROM odium.email_codes WHERE expires_at <= $1", [now]],
    ["DELETE FROM odium.limits WHERE reset_at <= $1", [now]]
  ]);
}

function findUser(env, username) {
  return env.DB.one("SELECT * FROM odium.users WHERE username_key = $1", [usernameKey(username)]);
}

function publicUser(user) {
  return { username: user.username, email: user.email || "", hasRecovery: !!user.recovery_hash, isAdmin: !!user.is_admin, createdAt: user.created_at };
}

async function openSession(env, userId, ttl, scope) {
  const token = toBase64Url(randomBytes(32));
  const now = Date.now();
  await env.DB.run("INSERT INTO odium.sessions (token_hash, user_id, scope, created_at, expires_at, ttl) VALUES ($1, $2, $3, $4, $5, $6)", [await sha256(token), userId, scope || "full", now, now + ttl, ttl]);
  return token;
}

async function requireSession(req, env, allowSetup) {
  const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.get("Authorization") || "");
  const expired = () => new ApiError(401, "SESSION_EXPIRED", "Oturumun kapanmış. Yeniden giriş yap.");
  if (!m) throw expired();
  const tokenHash = await sha256(m[1]);
  const row = await env.DB.one("SELECT u.*, s.scope AS s_scope, s.expires_at AS s_expires, s.ttl AS s_ttl FROM odium.sessions s JOIN odium.users u ON u.id = s.user_id WHERE s.token_hash = $1", [tokenHash]);
  if (!row || row.s_expires <= Date.now()) throw expired();
  if (row.disabled) throw new ApiError(403, "ACCOUNT_DISABLED", "Bu hesap kapatılmış. Stüdyo yöneticisine yaz.");
  if (row.s_scope === "setup" && !allowSetup) throw new ApiError(403, "MUST_CHANGE", "Önce giriş bilgilerini belirle.");
  return { user: row, tokenHash };
}

async function verifyKey(env, user, key) {
  // Olmayan kullanıcıda da aynı iş yapılır: yanıt süresi hesabın varlığını ele vermesin.
  const hash = await passHash(env, user ? user.salt : "yok", key);
  return !!user && sameHash(hash, user.pass_hash);
}

// Yeni şifre + yeni kurtarma kodu yazar, bütün eski oturumları kapatır, yeni oturum açar.
// Kullanıcı adı ya da e-posta değiştiyse `user` içindeki yeni değerler de aynı işlemde yazılır.
async function replaceCredentials(env, user, newKey, remember) {
  const salt = toBase64Url(randomBytes(16));
  const recoveryCode = readableCode(4, 4);
  try {
    await env.DB.tx([
      ["UPDATE odium.users SET username = $2, username_key = $3, email = $4, salt = $5, pass_hash = $6, recovery_hash = $7, must_change = 0, claimable = 0, claim_until = NULL, last_login_at = $8 WHERE id = $1",
        [user.id, user.username, usernameKey(user.username), user.email || null, salt, await passHash(env, salt, newKey), await codeHash(env, user.id, "recovery", recoveryCode), Date.now()]],
      ["DELETE FROM odium.sessions WHERE user_id = $1", [user.id]],
      ["DELETE FROM odium.email_codes WHERE user_id = $1", [user.id]]
    ]);
  } catch (e) {
    if (e && e.code === "23505") throw nameTaken(); // ad o anda başkasında
    throw e;
  }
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
  const inviteKey = mode === "acik" ? "" : normalizeCode(body.inviteCode);
  if (mode !== "acik") {
    const invite = await env.DB.one("SELECT used_at FROM odium.invites WHERE code_key = $1", [inviteKey]);
    if (!invite) throw new ApiError(403, "BAD_INVITE", "Davet kodu yanlış. Kodu stüdyo yöneticisinden iste.");
    if (invite.used_at) throw inviteUsed();
  }
  const username = cleanName(body.username);
  const key = requireKey(body.key, "key");
  const email = cleanEmail(body.email);

  let user = await findUser(env, username);
  if (user && (user.disabled || !user.claimable)) throw nameTaken();

  // Kod önce harcanır: aynı anda iki kişi aynı kodla giremesin. Kayıt tamamlanmazsa geri verilir.
  if (inviteKey && !(await env.DB.run("UPDATE odium.invites SET used_at = $2, used_by = $3 WHERE code_key = $1 AND used_at IS NULL", [inviteKey, Date.now(), username]))) throw inviteUsed();
  try {
    return await createAccount(env, user, username, key, email, body.remember);
  } catch (e) {
    if (inviteKey) await env.DB.run("UPDATE odium.invites SET used_at = NULL, used_by = NULL WHERE code_key = $1", [inviteKey]);
    throw e;
  }
}

function inviteUsed() {
  return new ApiError(403, "BAD_INVITE", "Bu davet kodu kullanılmış. Her kod tek kişiliktir, yöneticiden yenisini iste.");
}

async function createAccount(env, user, username, key, email, remember) {
  if (user) {
    // Davet koduyla yalnızca hiç kullanılmamış (v2'den aktarılmış) hesap alınabilir.
    user.username = username;
    user.email = email;
  } else {
    user = {
      id: crypto.randomUUID(),
      username,
      email,
      created_at: Date.now()
    };
    // must_change = 1 ile açılır; şifre bir sonraki adımda yazılır. Araya hata girerse ad kilitli kalmaz.
    try {
      await env.DB.run("INSERT INTO odium.users (id, username, username_key, salt, pass_hash, email, must_change, claimable, created_at) VALUES ($1, $2, $3, '-', '-', $4, 1, 1, $5)", [user.id, user.username, usernameKey(user.username), email, user.created_at]);
    } catch (e) {
      if (e && e.code === "23505") throw nameTaken(); // aynı ad o anda başkası tarafından alındı
      throw e;
    }
  }
  return replaceCredentials(env, user, key, remember);
}

async function login({ env, ctx, body, ip }) {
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
    if (Date.now() > user.claim_until) {
      throw new ApiError(403, "LEGACY_EXPIRED", user.claimable
        ? "Eski şifreyle geçiş süresi doldu. Aynı kullanıcı adıyla ve davet koduyla yeniden kayıt ol."
        : "Geçici şifrenin süresi doldu. Yöneticiden yenisini iste.");
    }
    return { ok: true, mustChange: true, token: await openSession(env, user.id, SETUP_TTL, "setup"), user: publicUser(user) };
  }
  await env.DB.run("UPDATE odium.users SET last_login_at = $2 WHERE id = $1", [user.id, Date.now()]);
  ctx.waitUntil(sweep(env).catch((e) => console.error(e.message)));
  return { ok: true, token: await openSession(env, user.id, body.remember ? REMEMBER_TTL : SHORT_TTL), user: publicUser(user) };
}

async function me({ req, env }) {
  const { user, tokenHash } = await requireSession(req, env);
  // Kullanılan oturum uzar; ömrünün yarısı geçmeden veritabanına yazılmaz.
  if (user.s_expires - Date.now() < user.s_ttl / 2) {
    await env.DB.run("UPDATE odium.sessions SET expires_at = $2 WHERE token_hash = $1", [tokenHash, Date.now() + user.s_ttl]);
  }
  return { ok: true, user: publicUser(user) };
}

async function logout({ req, env }) {
  const { tokenHash } = await requireSession(req, env, true);
  await env.DB.run("DELETE FROM odium.sessions WHERE token_hash = $1", [tokenHash]);
  return { ok: true };
}

async function confirmPassword(env, user, key) {
  const limit = "confirm:" + user.id;
  await hit(env, limit, 10, 10 * MINUTE);
  if (!(await verifyKey(env, user, requireKey(key, "currentKey")))) throw new ApiError(403, "BAD_PASSWORD", "Şu anki şifren yanlış.");
  await clearHits(env, limit);
}

// Üç yoldan gelinir: ilk giriş (must_change), e-posta kodu ('setup' oturumu) ya da hesap ayarları.
async function changePassword({ req, env, body }) {
  const { user } = await requireSession(req, env, true);
  const newKey = requireKey(body.newKey, "newKey");
  if (user.must_change) {
    if (await verifyKey(env, user, newKey)) throw new ApiError(400, "SAME_PASSWORD", "Eski şifreni kullanamazsın. Yeni bir şifre belirle.");
    if (body.username) {
      const username = cleanName(body.username);
      const owner = await findUser(env, username);
      if (owner && owner.id !== user.id) throw nameTaken();
      user.username = username;
    }
    user.email = cleanEmail(body.email) || user.email;
  } else if (user.s_scope !== "setup") {
    await confirmPassword(env, user, body.currentKey);
  }
  return replaceCredentials(env, user, newKey, body.remember);
}

async function changeEmail({ req, env, body }) {
  const { user } = await requireSession(req, env);
  await confirmPassword(env, user, body.currentKey);
  const email = cleanEmail(body.email);
  await env.DB.run("UPDATE odium.users SET email = $2 WHERE id = $1", [user.id, email]);
  return { ok: true, user: publicUser({ ...user, email }) };
}

async function newRecoveryCode({ req, env, body }) {
  const { user } = await requireSession(req, env);
  await confirmPassword(env, user, body.currentKey);
  const recoveryCode = readableCode(4, 4);
  await env.DB.run("UPDATE odium.users SET recovery_hash = $2 WHERE id = $1", [user.id, await codeHash(env, user.id, "recovery", recoveryCode)]);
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

// "E-posta ya da kullanıcı adı": aynı adrese bağlı birden çok hesap olabilir.
async function findByIdentity(env, identity) {
  const text = String(identity == null ? "" : identity).trim();
  if (text.includes("@")) return env.DB.all("SELECT * FROM odium.users WHERE lower(email) = lower($1) AND disabled = 0 ORDER BY username_key", [text]);
  const user = await findUser(env, text);
  return user && !user.disabled ? [user] : [];
}

async function mailCodes(env, identity) {
  const users = (await findByIdentity(env, identity)).filter((u) => u.email);
  if (!users.length) return;
  const lines = [];
  for (const user of users) {
    const code = digitCode(8);
    await env.DB.run(
      "INSERT INTO odium.email_codes (user_id, code_hash, expires_at, attempts) VALUES ($1, $2, $3, 0) ON CONFLICT (user_id) DO UPDATE SET code_hash = $2, expires_at = $3, attempts = 0",
      [user.id, await codeHash(env, user.id, "email", code), Date.now() + EMAIL_CODE_TTL]);
    lines.push("Kullanıcı adın: " + user.username + "\nSıfırlama kodun: " + code);
  }
  await sendMail(env, users[0].email, "Odium Audition giriş bilgilerin",
    "Merhaba,\n\n" + lines.join("\n\n") +
    "\n\nŞifreni hatırlıyorsan bu adla giriş yapman yeterli. Hatırlamıyorsan kodu panele yazıp yeni şifreni belirle. Kod 20 dakika geçerli." +
    "\n\nBu isteği sen yapmadıysan bu e-postayı yok say; şifren değişmedi.\n\nOdium Stüdyo");
}

// Kaç kez istendiği sınırlanmaz. Yanıt hep aynıdır ve gönderimi beklemez: hesabın varlığını ele vermesin.
async function requestEmailCode({ env, ctx, body }) {
  if (!mailEnabled(env)) throw new ApiError(501, "MAIL_OFF", "Bu sunucuda e-postayla kurtarma kapalı. Kurtarma kodunu kullan ya da yöneticiye yaz.");
  ctx.waitUntil(mailCodes(env, body.identity).catch((e) => console.error(e.message)));
  return { ok: true };
}

// Doğru kod, yalnızca yeni şifre belirleyebilen kısa bir oturum açar ve kullanıcı adını bildirir.
async function openWithEmailCode({ env, body, ip }) {
  await hit(env, "reset:" + ip, 60, HOUR);
  for (const user of await findByIdentity(env, body.identity)) {
    // Deneme hakkı önce düşülür: aynı anda gelen istekler 5 deneme sınırını aşamasın.
    const row = await env.DB.one("UPDATE odium.email_codes SET attempts = attempts + 1 WHERE user_id = $1 RETURNING code_hash, expires_at, attempts", [user.id]);
    if (!row || row.expires_at <= Date.now() || row.attempts > 5) continue;
    if (!sameHash(await codeHash(env, user.id, "email", body.code), row.code_hash)) continue;
    await env.DB.run("DELETE FROM odium.email_codes WHERE user_id = $1", [user.id]);
    return { ok: true, token: await openSession(env, user.id, SETUP_TTL, "setup"), user: publicUser(user) };
  }
  throw new ApiError(403, "BAD_CODE", "Kod yanlış ya da süresi dolmuş. Yeni kod isteyebilirsin.");
}

/* ------------------------------ yönetim ------------------------------ */

// Panelden, yönetici hesabının kendi oturumuyla yapılabilenler. Gerisi yalnızca kurulum anahtarıyla.
const PANEL_ACTIONS = ["users", "invite", "invites", "invite-create", "invite-delete", "create", "disable", "remove", "role"];

// İstek kurulum anahtarıyla geldiyse null, panelden geldiyse yöneticinin kendisi döner.
async function requireAdmin({ req, env, ip }, action) {
  const header = req.headers.get("Authorization") || "";
  if (header.startsWith("Bearer ") && PANEL_ACTIONS.includes(action)) {
    const { user } = await requireSession(req, env);
    if (!user.is_admin) throw new ApiError(403, "NOT_ADMIN", "Bu işlem yalnızca yöneticilere açık.");
    return user;
  }
  const given = /^Admin (.{20,200})$/.exec(header);
  if (given && sameHash(await sha256(given[1]), await sha256(env.ADMIN_KEY))) return null;
  await hit(env, "admin:" + ip, 10, HOUR);
  throw new ApiError(401, "BAD_ADMIN_KEY", "Yönetici anahtarı yanlış.");
}

function notSelf(actor, user) {
  if (actor && user && actor.id === user.id) throw new ApiError(400, "OWN_ACCOUNT", "Bunu kendi hesabında yapamazsın. Şifreni hesap menüsünden değiştirebilirsin.");
}

async function adminTarget({ env, body, actor }) {
  const user = await findUser(env, body.username);
  notSelf(actor, user);
  if (!user) throw new ApiError(404, "NO_USER", "Kullanıcı bulunamadı: " + body.username);
  return user;
}

async function newInvite(env, note, given) {
  const code = given || "ODIUM-" + readableCode(2, 4);
  if (!(await env.DB.run("INSERT INTO odium.invites (code_key, code, note, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (code_key) DO NOTHING", [normalizeCode(code), code, note, Date.now()]))) {
    throw new ApiError(409, "INVITE_EXISTS", "Bu kod daha önce oluşturulmuş. Başka bir kod yaz.");
  }
  return code;
}

const admin = {
  async users({ env }) {
    const users = await env.DB.all(
      "SELECT username, email IS NOT NULL AS has_email, must_change, is_admin, disabled, created_at, last_login_at FROM odium.users ORDER BY username_key", []);
    return { ok: true, users };
  },
  // Bütün kodlar; önce kullanılmayanlar.
  async invites({ env }) {
    return { ok: true, invites: await env.DB.all("SELECT code, note, created_at, used_at, used_by FROM odium.invites ORDER BY used_at DESC NULLS FIRST, created_at DESC, code LIMIT 500", []) };
  },
  // Her not (kişi adı) için ayrı kod üretir.
  async "invite-create"({ env, body }) {
    const notes = (Array.isArray(body.notes) ? body.notes : [""]).map((n) => String(n == null ? "" : n).normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, 60));
    if (!notes.length || notes.length > 100) throw new ApiError(400, "BAD_REQUEST", "Bir seferde 1 ile 100 arasında kod oluşturabilirsin.");
    const invites = [];
    for (const note of notes) invites.push({ code: await newInvite(env, note), note });
    return { ok: true, invites };
  },
  // Kullanılmamış kodu iptal eder.
  async "invite-delete"({ env, body }) {
    if (!(await env.DB.run("DELETE FROM odium.invites WHERE code_key = $1 AND used_at IS NULL", [normalizeCode(body.code)]))) throw new ApiError(404, "NO_INVITE", "Kod bulunamadı ya da kullanılmış.");
    return { ok: true };
  },
  // Kayıt modu ve sıradaki sahipsiz kod (yoksa üretilir). 3.0 panelindeki "Davet kodu" satırı bunu gösterir.
  async invite({ env, body }) {
    if (body.mode) {
      if (!["davetli", "acik", "kapali"].includes(body.mode)) throw new ApiError(400, "BAD_REQUEST", "Kayıt modu davetli, acik ya da kapali olabilir.");
      await setSetting(env, "registration", body.mode);
    }
    if (body.code) {
      const code = String(body.code).normalize("NFKC").trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9 -]{4,38}[A-Z0-9]$/.test(code) || normalizeCode(code).length < 6) throw new ApiError(400, "BAD_CODE_FORMAT", "Davet kodu en az 6 karakter olmalı; İngilizce harf, rakam ve tire kullanabilirsin.");
      await newInvite(env, "", code);
    }
    const next = await env.DB.one("SELECT code FROM odium.invites WHERE used_at IS NULL AND note = '' ORDER BY created_at DESC, code LIMIT 1", []);
    return { ok: true, inviteCode: next ? next.code : await newInvite(env, ""), registration: await setting(env, "registration", "davetli") };
  },
  async recovery(c) {
    const user = await adminTarget(c);
    const recoveryCode = readableCode(4, 4);
    await c.env.DB.run("UPDATE odium.users SET recovery_hash = $2 WHERE id = $1", [user.id, await codeHash(c.env, user.id, "recovery", recoveryCode)]);
    return { ok: true, username: user.username, recoveryCode };
  },
  // Hesabı geçici şifreyle yeniden oluşturur (yoksa açar). Kişi ilk girişte adını ve şifresini kendi belirler.
  async create({ env, body, actor }) {
    const username = cleanName(body.username);
    const salt = toBase64Url(randomBytes(16));
    const hash = await passHash(env, salt, requireKey(body.key, "key"));
    const until = Date.now() + TEMP_PASSWORD_WINDOW;
    const old = await findUser(env, username);
    notSelf(actor, old);
    if (old && body.onlyNew) throw nameTaken();
    if (old) {
      await env.DB.tx([
        ["UPDATE odium.users SET salt = $2, pass_hash = $3, recovery_hash = NULL, must_change = 1, claimable = 0, claim_until = $4, disabled = 0 WHERE id = $1", [old.id, salt, hash, until]],
        ["DELETE FROM odium.sessions WHERE user_id = $1", [old.id]],
        ["DELETE FROM odium.email_codes WHERE user_id = $1", [old.id]]
      ]);
    } else {
      await env.DB.run("INSERT INTO odium.users (id, username, username_key, salt, pass_hash, must_change, claim_until, created_at) VALUES ($1, $2, $3, $4, $5, 1, $6, $7)",
        [crypto.randomUUID(), username, usernameKey(username), salt, hash, until, Date.now()]);
    }
    return { ok: true, username: old ? old.username : username, created: !old };
  },
  async role(c) {
    const user = await adminTarget(c);
    const on = c.body.admin ? 1 : 0;
    // v2 şifreleri herkese açık git geçmişinde: o şifreyle duran hesap yönetici olamaz.
    if (on && user.claimable) throw new ApiError(400, "NOT_CLAIMED", "Bu kişi henüz kendi şifresini belirlemedi. Önce şifresini değiştir ya da ilk girişini bekle.");
    await c.env.DB.run("UPDATE odium.users SET is_admin = $2 WHERE id = $1", [user.id, on]);
    return { ok: true, username: user.username, admin: !!on };
  },
  async disable(c) {
    const user = await adminTarget(c);
    const off = c.body.disabled ? 1 : 0;
    await c.env.DB.tx([
      ["UPDATE odium.users SET disabled = $2 WHERE id = $1", [user.id, off]],
      ["DELETE FROM odium.sessions WHERE user_id = $1 AND $2 = 1", [user.id, off]]
    ]);
    return { ok: true, username: user.username, disabled: !!off };
  },
  async remove(c) {
    const user = await adminTarget(c);
    await c.env.DB.run("DELETE FROM odium.users WHERE id = $1", [user.id]); // oturum ve kodlar da silinir (cascade)
    return { ok: true, username: user.username };
  },
  // v2'nin koda gömülü hesapları. Var olan kullanıcıya dokunmaz; tekrar çalıştırmak güvenlidir.
  async import({ env, body }) {
    const list = Array.isArray(body.users) ? body.users.slice(0, 500) : [];
    let added = 0;
    for (const u of list) {
      const name = String(u.username || "").normalize("NFKC").trim();
      if (!usernameKey(name) || name.length > 64) continue;
      // Bir kez aktarılan ad yeniden gelmez: kişi adını değiştirdiyse ya da hesap silindiyse eskisi dirilmesin.
      if (!(await env.DB.run("INSERT INTO odium.settings (key, value) VALUES ($1, '1') ON CONFLICT (key) DO NOTHING", ["v2:" + usernameKey(name)]))) continue;
      const salt = toBase64Url(randomBytes(16));
      const r = await env.DB.run("INSERT INTO odium.users (id, username, username_key, salt, pass_hash, must_change, claimable, claim_until, created_at) VALUES ($1, $2, $3, $4, $5, 1, 1, $6, $7) ON CONFLICT(username_key) DO NOTHING", [crypto.randomUUID(), name, usernameKey(name), salt, await passHash(env, salt, requireKey(u.key, "key")), Date.now() + LEGACY_CLAIM_WINDOW, Date.now()]);
      added += r;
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
  "POST /v1/reset/code": openWithEmailCode
};

function clientIp(req) {
  return req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "yerel";
}

async function handle(req, env, ctx) {
  // Supabase adresin başına fonksiyon adını ekler: /odium-hesap/v1/login
  const path = new URL(req.url).pathname.replace(/^.*?(?=\/v1\/)/, "").replace(/\/+$/, "");
  if (!env.PEPPER || !env.ADMIN_KEY) throw new ApiError(503, "NOT_READY", "Hesap sunucusunun kurulumu tamamlanmamış.");

  const isAdmin = path.startsWith("/v1/admin/") && req.method === "POST";
  const name = path.slice("/v1/admin/".length);
  const route = isAdmin ? (Object.hasOwn(admin, name) ? admin[name] : null) : ROUTES[req.method + " " + path];
  if (!route) throw new ApiError(404, "NOT_FOUND", "Böyle bir adres yok.");

  // IP'nin kendisi saklanmaz, yalnızca deneme sayacı için karması kullanılır.
  const ip = (await hmac(env.PEPPER, "ip|" + clientIp(req))).slice(0, 22);
  const c = { req, env, ctx, ip, body: {} };
  if (isAdmin) c.actor = await requireAdmin(c, name);
  if (req.method === "POST") {
    const text = await req.text();
    if (text.length > MAX_BODY) throw new ApiError(413, "TOO_LARGE", "İstek çok büyük.");
    try { c.body = text ? JSON.parse(text) : {}; } catch { throw new ApiError(400, "BAD_REQUEST", "İstek okunamadı."); }
    if (!c.body || typeof c.body !== "object") throw new ApiError(400, "BAD_REQUEST", "İstek okunamadı.");
  }
  return route(c);
}

export async function serve(req, env, ctx) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    return json(200, await handle(req, env, ctx));
  } catch (e) {
    if (e instanceof ApiError) return json(e.status, { ok: false, code: e.code, message: e.message, ...e.extra });
    console.error(e && e.stack ? e.stack : e);
    return json(500, { ok: false, code: "SERVER_ERROR", message: "Hesap sunucusunda beklenmeyen bir hata oldu. Biraz sonra tekrar dene." });
  }
}
