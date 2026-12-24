-- Odium hesap veritabanı. Şifreler, kodlar ve oturum anahtarları yalnızca karma (hash) olarak durur.

CREATE TABLE users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL,
  username_key  TEXT NOT NULL UNIQUE,      -- büyük/küçük harf ve ı/i farkı giderilmiş ad
  salt          TEXT NOT NULL,
  pass_hash     TEXT NOT NULL,
  email         TEXT,
  recovery_hash TEXT,
  must_change   INTEGER NOT NULL DEFAULT 0, -- 1: v2'den aktarıldı, ilk girişte yeni şifre belirleyecek
  disabled      INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  scope      TEXT NOT NULL DEFAULT 'full',  -- 'setup': yalnızca yeni şifre belirleyebilir
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ttl        INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE email_codes (
  user_id    TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE limits (
  key      TEXT PRIMARY KEY,
  count    INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO settings (key, value) VALUES ('registration', 'davetli');
