-- Odium hesap veritabanı (Supabase / Postgres). Tekrar çalıştırmak güvenlidir.
-- Şifreler, kodlar ve oturum anahtarları yalnızca karma (hash) olarak durur.
-- Tablolar "odium" şemasındadır: Supabase'in herkese açık REST arayüzü yalnızca "public" şemasını sunar.
-- Buna ek olarak RLS açık ve izinler kapalıdır; tablolara yalnızca hesap sunucusu erişir.

create schema if not exists odium;

create table if not exists odium.users (
  id            text primary key,
  username      text not null,
  username_key  text not null unique,       -- büyük/küçük harf ve ı/i farkı giderilmiş ad
  salt          text not null,
  pass_hash     text not null,
  email         text,
  recovery_hash text,
  must_change   integer not null default 0, -- 1: ilk girişte kullanıcı adını ve şifresini kendi belirleyecek
  disabled      integer not null default 0,
  claim_until   bigint,                     -- must_change hesaba geçici şifreyle girilebilecek son an
  created_at    bigint not null,
  last_login_at bigint
);

create table if not exists odium.sessions (
  token_hash text primary key,
  user_id    text not null references odium.users(id) on delete cascade,
  scope      text not null default 'full',  -- 'setup': yalnızca giriş bilgilerini belirleyebilir
  created_at bigint not null,
  expires_at bigint not null,
  ttl        bigint not null
);
create index if not exists users_email on odium.users(lower(email));
create index if not exists sessions_user on odium.sessions(user_id);
create index if not exists sessions_expiry on odium.sessions(expires_at);

create table if not exists odium.email_codes (
  user_id    text primary key references odium.users(id) on delete cascade,
  code_hash  text not null,
  expires_at bigint not null,
  attempts   integer not null default 0
);

create table if not exists odium.limits (
  key      text primary key,
  count    integer not null,
  reset_at bigint not null
);

create table if not exists odium.settings (
  key   text primary key,
  value text not null
);
insert into odium.settings (key, value) values ('registration', 'davetli') on conflict (key) do nothing;

-- 3.0'ın ilk kurulumundan sonra eklenen sütunlar.
--  is_admin : panelde "Kullanıcılar" ekranını görür
--  claimable: v2'den gelen ve hiç kullanılmamış hesap; eski şifresi herkese açık olduğundan davet koduyla da alınabilir
alter table odium.users add column if not exists is_admin integer not null default 0;
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'odium' and table_name = 'users' and column_name = 'claimable') then
    alter table odium.users add column claimable integer not null default 0;
    update odium.users set claimable = 1 where must_change = 1 and last_login_at is null;
    insert into odium.settings (key, value) select 'v2:' || username_key, '1' from odium.users on conflict (key) do nothing;
  end if;
end $$;

-- Davet kodları tek kullanımlıktır: kayıt olunca used_at dolar ve kod bir daha geçmez.
create table if not exists odium.invites (
  code_key   text primary key,              -- tire, boşluk ve benzer harf farkı giderilmiş kod
  code       text not null,
  note       text not null default '',      -- kimin için verildiği
  created_at bigint not null,
  used_at    bigint,
  used_by    text
);
delete from odium.settings where key = 'invite_code'; -- önceki sürümün herkese ortak kodu

alter table odium.invites enable row level security;
alter table odium.users enable row level security;
alter table odium.sessions enable row level security;
alter table odium.email_codes enable row level security;
alter table odium.limits enable row level security;
alter table odium.settings enable row level security;

do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema odium from %I', r);
      execute format('revoke all on all tables in schema odium from %I', r);
    end if;
  end loop;
end $$;
