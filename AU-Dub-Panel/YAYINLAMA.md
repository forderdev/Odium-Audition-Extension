# 3.0'ı yayınlama

Güncelleme kanalının sahibi (`forderdev/Odium-Audition-Extension`) için. Sırayı bozma: **sürüm numarası en son** değişir. Önce değişirse açık paneller henüz olmayan kurulumu indirmeye çalışır.

Gerekenler: Git, [Node.js](https://nodejs.org) 22.19 ya da üstü, ücretsiz bir [Cloudflare](https://dash.cloudflare.com/sign-up) hesabı (kart istemez).

## 1. Kodu al

Pull request'i `main`'e birleştir, sonra depoyu bilgisayarına al:

```bash
git clone https://github.com/forderdev/Odium-Audition-Extension
```

Depo zaten sende varsa içinde `git pull` yeter.

Dosyaları GitHub sitesinden sürükleyip yükleme: silinen eski hesap dosyaları depoda kalır. ZIP olarak da indirme: eski hesaplar git geçmişinden okunuyor.

## 2. Hesap sunucusunu kur

```bash
cd Odium-Audition-Extension/AU-Dub-Panel/server
```

```bash
npm install
```

```bash
npm run kur
```

Tarayıcı açılınca Cloudflare'e giriş yapıp izin ver. Gerisini komut yapar: veritabanını açar, sunucuyu yayınlar, 2.0'daki hesapları taşır, adresi panele yazar. Sonunda bir **davet kodu** gösterir; yeni kayıt olacaklara bunu verirsin.

Yarıda kalırsa aynı komutu yeniden çalıştır; hesaplar silinmez.

`server/.gizli.json` dosyasını güvenli bir yere yedekle. Yönetici anahtarı oradadır, git'e girmez, kimseyle paylaşılmaz.

## 3. Sunucu adresini depoya gönder

`AU-Dub-Panel` klasöründe:

```bash
cd ..
```

```bash
git add version.json installer/version.json client/js/config.js server/wrangler.toml
```

```bash
git commit -m "Hesap sunucusu bağlandı"
```

```bash
git push
```

`version.json` bu aşamada hâlâ `2.0` der; doğrusu bu.

## 4. Sürümü yayınla

GitHub'da **Releases > Draft a new release**:

- Tag: `v3.0`
- Dosya: `AU-Dub-Panel/dist/OdiumAuditionPluginSetup.exe` (adı aynen kalsın)
- **Set as the latest release** işaretli olsun

Depodaki kurulum dosyası 3.0 olarak hazır; yeniden derlemen gerekmez, sunucu adresini `version.json`'dan okur.

Bu noktada kurulumu bir bilgisayarda çalıştırıp giriş yapmayı dene. Sorun varsa kimse etkilenmeden düzeltirsin.

## 5. Güncellemeyi duyur

`AU-Dub-Panel` klasöründe (üzerine yazmayı sorarsa onayla):

```bash
copy installer\version.json version.json
```

```bash
git commit -am "3.0 yayında"
```

```bash
git push
```

Birkaç dakika içinde açık panellerde **Güncelle** çıkar.

## Kullanıcılar ne görecek

- **2.0'da hesabı olan:** eski adı ve şifresiyle bir kez girer, kendi yeni şifresini belirler. Eski şifreler herkese açık git geçmişinde okunabildiği için bu zorunludur ve **45 gün** geçerlidir. Süreyi kaçıran, aynı adla davet koduyla kayıt olur.
- **Yeni kişi:** davet koduyla kayıt olur.
- **Şifresini unutan:** kayıtta verilen kurtarma koduyla kendisi sıfırlar.

## Yönetim

`AU-Dub-Panel/server` klasöründe:

| Komut | Ne yapar |
|---|---|
| `npm run yonet -- liste` | Bütün hesaplar |
| `npm run yonet -- davet` | Davet kodunu gösterir |
| `npm run yonet -- davet-yenile` | Yeni davet kodu; eskisi geçersiz olur |
| `npm run yonet -- kayit acik` | Kod sormadan herkes kayıt olabilir (`davetli`, `kapali`) |
| `npm run yonet -- kurtar "Ad"` | Kurtarma kodunu da kaybedene yenisini verir |
| `npm run yonet -- kapat "Ad"` | Hesabı kapatır (`ac` geri açar, `sil` siler) |

### Şifre sıfırlama kodunu e-postayla da göndermek (isteğe bağlı)

```bash
npm run eposta
```

Ücretsiz bir Brevo ya da Resend anahtarı ister; nereden alınacağını komut yazar. Açılınca panelde "E-postayla" seçeneği kendiliğinden görünür. Açmasan da kurtarma koduyla sıfırlama çalışır.
