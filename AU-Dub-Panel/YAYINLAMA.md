# Yayın ve hesap sunucusu

3.0'ın hesap sunucusu kurulu ve panele bağlı. Bu dosya sonraki sürümler, yönetim ve gerekirse yeniden kurulum içindir.

## Yeni sürüm yayınlama

Sırayı bozma: **sürüm numarası en son** değişir. Önce değişirse açık paneller henüz olmayan kurulumu indirmeye çalışır.

1. Kodu `main`'e gönder. `AU-Dub-Panel/version.json` bu aşamada eski sürümü göstermeye devam eder.
2. GitHub'da **Releases > Draft a new release**: tag `vX.Y`, dosya `AU-Dub-Panel/dist/OdiumAuditionPluginSetup.exe` (adı aynen kalsın), **Set as the latest release** işaretli.
3. Kurulumu bir bilgisayarda dene.
4. `installer/version.json` dosyasını `version.json` üzerine kopyala, commit'le ve gönder. Birkaç dakika içinde açık panellerde **Güncelle** çıkar.

## Kullanıcılar ne görür

- **2.0'da hesabı olan:** eski adı ve şifresiyle bir kez girer, kendi kullanıcı adını ve şifresini belirler. Eski şifreler herkese açık git geçmişinde okunabildiği için bu zorunludur ve **45 gün** geçerlidir. Süreyi kaçıran, aynı adla davet koduyla kayıt olur.
- **Yeni kişi:** davet koduyla kayıt olur, adını ve şifresini kendi belirler.
- **Şifresini unutan:** kayıtta verilen kurtarma koduyla kendisi sıfırlar.
- **Adını da, kodunu da unutan:** yöneticiye yazar. Yönetici panelden geçici şifre verir; kişi girince kendi adını ve şifresini yeniden belirler.

## Yönetim

Yönetici hesapla girince panelde sağ üstteki ada basıp **Kullanıcılar**'ı aç: şifre değiştirme, kullanıcı ekleme, davet kodunu değiştirme, hesabı kapatma ya da silme, başkasını yönetici yapma oradadır.

Aynı ekranı başka bir siteye (ör. launcher yönetim paneli) eklemek için: [server/YONETIM-API.md](server/YONETIM-API.md).

### Komut satırından

Gerekenler: Git, [Node.js](https://nodejs.org) 22.19 ya da üstü. Depoyu `git clone` ile al (ZIP olarak indirme) ve `AU-Dub-Panel/server` klasöründe bir kez:

```bash
npm run kur
```

Projenin sahibi olan Supabase hesabından bir [erişim anahtarı](https://supabase.com/dashboard/account/tokens) ister. Var olan hesaplara dokunmaz; bu bilgisayar için yeni bir yönetici anahtarı üretip `server/.gizli.json` dosyasına yazar (git'e girmez, kimseyle paylaşılmaz). Yönetici anahtarı tektir: başka bir bilgisayarda kurunca önceki geçersiz olur.

| Komut | Ne yapar |
|---|---|
| `npm run yonet -- liste` | Bütün hesaplar |
| `npm run yonet -- olustur "Ad"` | Hesabı geçici şifreyle yeniden oluşturur, yoksa açar |
| `npm run yonet -- kurtar "Ad"` | Yeni kurtarma kodu verir |
| `npm run yonet -- davet` | Davet kodunu gösterir |
| `npm run yonet -- davet-yenile` | Yeni davet kodu (ardına kendi kodunu yazabilirsin); eskisi geçersiz olur |
| `npm run yonet -- yonetici "Ad"` | Panelde Kullanıcılar ekranını açar (`yonetici-al` geri alır) |
| `npm run yonet -- kayit acik` | Kod sormadan herkes kayıt olabilir (`davetli`, `kapali`) |
| `npm run yonet -- kapat "Ad"` | Hesabı kapatır (`ac` geri açar, `sil` siler) |

## E-postayla kurtarma (kapalı)

Kullanılmıyor ve panelde görünmüyor. İleride açılmak istenirse ücretsiz bir servis gerekir. [Brevo](https://www.brevo.com) alan adı istemez: **Senders** bölümünde bir gönderen adres doğrula, **SMTP & API > API Keys**'ten anahtar oluştur.

Sonra ya `npm run eposta` çalıştır ya da Supabase'de **Edge Functions > Secrets** bölümüne şu ikisini ekle:

| Ad | Değer |
|---|---|
| `BREVO_API_KEY` | `xkeysib-` ile başlayan anahtar (Resend için `RESEND_API_KEY`, `re_` ile başlar) |
| `MAIL_FROM` | Doğruladığın gönderen adres |

Panelde "E-postayla" seçeneği kendiliğinden görünür.

## Bilinmesi gerekenler

- Supabase'in ücretsiz planında yaklaşık bir hafta hiç kullanılmayan proje duraklatılır. O sırada yeni giriş yapılamaz (açık oturumlar 30 gün çalışır). Supabase'de projeyi açıp **Restore** de.
- Supabase'deki `PEPPER` değerini silme ya da değiştirme: bütün şifreler geçersiz olur.

## Sıfırdan başka bir projeye kurmak

`ODIUM_SUPABASE_PROJECT` ortam değişkenine o Supabase hesabındaki boş bir projenin adını yazıp `npm run kur` çalıştır. Komut yeni adresi `version.json`, `installer/version.json` ve `client/js/config.js` dosyalarına yazar; bunları commit'le. Hesaplar eski projeden taşınmaz.
