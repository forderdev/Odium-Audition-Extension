# Yönetim ekranını başka bir siteye eklemek

Audition hesapları, launcher yönetim paneli gibi bir web sayfasından da yönetilebilir. Sunucu adresi: `client/js/config.js` içindeki `authUrl`.

## Kurallar

- Sayfa, Audition panelindeki **yönetici hesabıyla** giriş yapar ve dönen oturumu kullanır.
- `server/.gizli.json` içindeki kurulum anahtarını web sayfasına koyma: sayfayı açan herkes görür.
- Kullanıcı adları kişilerin yazdığı metindir; sayfaya `textContent` ile bas, `innerHTML` kullanma.

## En kısa yol

`client/js/auth.js` tarayıcıda da çalışır (HTTPS gerekir). Sayfaya ekle:

```html
<script>window.OdiumConfig = { authUrl: "SUNUCU_ADRESI" };</script>
<script src="auth.js"></script>
```

```js
await OdiumAuth.login(ad, sifre, true);              // mustChange dönerse kişi önce Audition panelinde bilgilerini belirlemeli
if (!OdiumAuth.user().isAdmin) { /* yönetici değil */ }

await OdiumAuth.admin("users");                      // { users: [{ username, must_change, is_admin, disabled, created_at, last_login_at }] }
await OdiumAuth.adminSetPassword(ad, gecici);        // şifresini değiştirir; ilk girişte kişi kendi bilgilerini belirler
await OdiumAuth.adminSetPassword(ad, gecici, true);  // yalnızca yeni hesap açar
await OdiumAuth.admin("invite");                     // { inviteCode, registration }
await OdiumAuth.admin("invite", { code: "ODIUM-2027" });   // kodu değiştirir; { rotate: true } rastgele üretir
await OdiumAuth.admin("role", { username: ad, admin: true });
await OdiumAuth.admin("disable", { username: ad, disabled: true });
await OdiumAuth.admin("remove", { username: ad });   // kalıcı
```

Hatalar `message` (gösterilecek Türkçe metin) ve `code` taşır. `SESSION_EXPIRED` gelirse yeniden giriş iste. Yönetici kendi hesabını kapatamaz, silemez, yetkisini alamaz (`OWN_ACCOUNT`).

Örnek ekran: `client/js/app.js` > `openUsers`.
