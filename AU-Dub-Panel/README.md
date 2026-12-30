# Odium Audition Plugin 3.0

Adobe Audition için oyun dublajı paneli (Odium Stüdyo). İki rol, her biri üç adım:

| Seslendiren | Mixçi |
|---|---|
| 1. **Orijinalleri diz** — klasördeki sesler isme göre sıralanıp session'ın 1. track'ine (`ORIGINAL_REF`) aralıklı dizilir. | 1. **Paketi aç** — seslendirenden gelen `.zip` seçilir; panel açar ve session'ı Audition'da açar. |
| 2. **Kaydını al, sonra eşle** — her orijinalin altına 2. track'e kayıt alınır; panel her kaydı üstündeki orijinale bağlar. | 2. **Mixdown al ve böl** — panel orijinal track'i susturup session'ın tamamını mixdown eder, her repliği kendi kaydının aralığından keser, ses düzeyini orijinaline eşitler. |
| 3. **Mixçiye gönder** — session kaydedilir, Audition tüm sesleriyle kopyalar, tek bir zip hazırlanır. | 3. **Orijinal isimlerle teslim et** — seçilen formatta, dosyalar **orijinal isimleriyle** çıkar. |

Temel kural: kayıt orijinalden uzun olabilir (3 sn'lik replik için 20 sn kayıt). Kayıt **asla** orijinal süreye kırpılmaz; kesim, kaydın timeline'daki gerçek aralığıdır.

## Kurulum (kullanıcı)

1. `OdiumAuditionPluginSetup.exe`'yi çalıştır (yönetici izni gerekmez).
2. Audition'ı tamamen kapatıp aç.
3. `Window > Extensions > Odium Audition Plugin`.

Kurulum; eski "AU Dub Panel" sürümünü kaldırır (içindeki FFmpeg'i taşır), CEP debug modunu açar ve FFmpeg yoksa indirir. Eski sürümden gelenlerde Audition'da bir kez *"Unable to load 'AU Dub Panel'"* yazan boş pencere çıkabilir; kapatmak yeterli.

Panel yeni sürümü kendisi bulur: üstte **Güncelle** çıkar, basınca kurulum iner ve açılır.

## Hesaplar

- **Yeni kişi:** "Hesabım yok, kayıt ol" → yöneticinin verdiği davet kodu, kullanıcı adı, şifre. Kayıttan sonra bir **kurtarma kodu** gösterilir; saklanmalıdır.
- **2.0'dan gelen:** eski kullanıcı adı ve şifresiyle bir kez girer, panel hemen kendi şifresini belirletir.
- **Şifresini unutan:** "Şifremi unuttum" → kurtarma koduyla ya da (açıldıysa) e-postaya gelen kodla yenisini kendisi belirler.
- **Şifre değiştirme, e-posta, yeni kurtarma kodu:** sağ üstteki kullanıcı adına tıkla.
- Giriş bir kez internet ister; sonra panel 30 gün internetsiz açılır.

Şifreler panelden çıkmaz ve hiçbir yerde açık hâliyle durmaz. Sunucunun kurulumu ve yönetimi: [YAYINLAMA.md](YAYINLAMA.md).

## Kullanım ipuçları

- **Takılırsan:** her adımın altında "Bu adımda takılırsan", sağ altta aranabilir **Takıldım** var. Hata çıkınca panel ne yapılacağını adım adım yazar.
- Panel, açık **multitrack session**'la çalışır ve hangi session'ı hedeflediğini üstte gösterir. Audition'da session açınca ya da başkasına geçince panel birkaç saniyede kendisi algılar. Bir clip'e çift tıklayıp dalga formunu açmış olsan da işlemler doğru session'a yapılır.
- **Kaldığın yerden devam:** proje verisi session klasöründe `.odium/project.json`'dadır; session açılınca kendisi yüklenir. Proje dosyası yoksa (session başka yere kaydedilmiş, eski sürümden kalma) panel projeyi session'daki `ORIGINAL_REF` clip'lerinden kurar; orijinalleri silip yeniden dizmek **gerekmez**.
- Panel odaktayken **Ctrl+S** session'ı ve projeyi kaydeder (paket yapmaz). Paket yalnız "Paketi hazırla" ile yapılır; 20 GB'tan büyükse en büyük dosyaları gösterip onay ister, disk alanı yetmezse başlamaz, aynı session'ın önceki paket zip'ini siler.
- Mixçi "Zip yok, sesler ayrı geldi" ile paketsiz de çalışabilir: 1. track orijinaller (isimleriyle), 2. track kayıtlar.
- Mix değişirse "Mixdown al ve böl"e tekrar basmak yeterli; eski mixdown dosyaları temizlenir.
- Kaydı olmayan repliğe export'ta **orijinal ses konmaz**; listede "kaydı yok" diye raporlanır.
- Çözülmezse sol alttaki **Hata raporunu kopyala** → rapor panoya gelir, destek için yapıştır.
- Gelişmiş araçlar ve log: sağ üstteki kullanıcı adı → Gelişmiş araçlar (ya da `↑ ↑ ↓ ↓ ← → ← → B A`).

## Klasörler

```text
Seslendiren session klasörü
  Bölüm 1.sesx
  .odium/project.json                  panel verisi
  Bölüm 1_Odium_YYYYMMDD_HHMMSS.zip     mixçiye gidecek paket

Paket (zip içeriği)
  Bölüm 1.sesx
  Bölüm 1_CopiedFiles/                 Audition'ın kopyaladığı tüm sesler
  .odium/project.json
  OKU_BENI.txt

Mixçi tarafında paket klasörüne eklenenler
  Audio/Mix/mixdown_*.wav              otomatik mixdown
  Audio/Takes/*__mixsplit.wav          repliklere bölünmüş parçalar
  Audio/Exports/                       teslim dosyaları (varsayılan çıkış)
```

v1.x paketleri (`.audub/project.json`) de açılır.

## Geliştirici notları

```text
CSXS/manifest.xml        CEP manifesti (id: com.odium.audition.plugin)
jsx/host.jsx             Audition ExtendScript köprüsü (ES3). Session bulma/odaklama,
                         clip dizme/okuma, kaydetme, session kopyası, otomatik mixdown
client/index.html        Arayüz
client/css/              Odium Stüdyo tasarım sistemi + gömülü fontlar (client/fonts)
client/js/app.js         Rol akışları, adım kartları, replik listesi, güncelleme
client/js/ui.js          Ortak arayüz parçaları: pencere, form, sanal liste
client/js/help.js        Yardım konuları ve hata kodu → çözüm eşlemesi
client/js/projectStore.js  Proje modeli ve Node tarafı motor: WAV başlığından süre,
                         Node'da WAV bölme + düzey eşitleme, toplu ffmpeg export,
                         paketleme, paket açma
client/js/auditionBridge.js  Promise tabanlı host çağrıları
client/js/auth.js        Hesap istemcisi (oturum, şifre türetme, çevrimdışı süre)
client/js/gate.js        Giriş, kayıt ve şifre sıfırlama ekranları
client/js/config.js      Hesap sunucusunun adresi ve güncelleme kanalı
server/                  Hesap sunucusu (Supabase Edge Function + Postgres), kurulum ve yönetim komutları
installer/               Inno Setup betiği + ikon
tests/                   node --test birim testleri
```

Testler (FFmpeg PATH'te ya da eklenti klasöründeyse gerçek ses işlenir):

```bash
node --test tests/*.test.js
```

Hesap sunucusunun testleri: `cd server`, `npm install`, `npm test`.

Panel Chromium 74 (Audition 2021) ile 99 arasında çalışmalı: `?.`, `??`, `catch {}`, flex `gap`, `:focus-visible` kullanma.

Geliştirme kopyasını Audition'a kurmak: `INSTALL.bat` (CEP debug portu için kök klasördeki `.debug`'ı da kopyala: `http://localhost:8088`).

Audition 26'da doğrulanan davranışlar (host.jsx başında da yazıyor): `app.activeDocument = x` yok sayılır, odak için `doc.activate()`; `app.openDocument` WAV'ı öne alır; clip zamanları sample cinsindendir; `Multitrack.MixdownAllToNewFile` diyalogsuz mixdown üretir; `doc.exportDocument(path, {copyReferencedDocuments:true})` session'ı tüm medyasıyla göreli yollarla kopyalar.

### Yeni sürüm yayınlama

3.0'ın ilk yayını ve hesap sunucusunun kurulumu için [YAYINLAMA.md](YAYINLAMA.md). Sonraki sürümlerde:

1. Sürümü artır: `client/js/projectStore.js` (`APP_VERSION`), `CSXS/manifest.xml`, `installer/OdiumAuditionPlugin.iss`, `installer/version.json`.
2. Derle: `"C:\Program Files\Inno Setup 7\ISCC.exe" installer\OdiumAuditionPlugin.iss` → `dist/OdiumAuditionPluginSetup.exe`.
3. GitHub'da yeni Release (tag `vX.Y`), asset: `OdiumAuditionPluginSetup.exe` (isim birebir).
4. Release'ten SONRA `installer/version.json`'u `AU-Dub-Panel/version.json`'un üzerine kopyalayıp push et. Açık paneller bunu okuyup güncelleme önerir.

## 3.0 değişiklikleri

- **Hesaplar veritabanında.** Koda gömülü hesap listesi kalktı. Herkes kendi hesabını açar, şifresini kendi belirler ve kendi sıfırlar.
- **Arayüz sadeleşti:** aynı siyah beyaz çizgi; açık olan tek adım büyük, bitenler başlığa iner. Biten adımda beyaz düğme "Devam"dır.
- **Panel içi yardım:** eksik bir şey varsa düğmeye basmadan söylenir; hatanın altında "Şimdi ne yap" adımları, her adımda sık takılınan yerler, aranabilir "Takıldım" penceresi.
- **Çökme ve donma:** Audition yanıt vermezse panel sonsuza dek beklemez, nedenini söyler; proje dosyası yarım yazılamaz; bozuk ses dosyası dizmeyi kilitlemez; yarım inen güncelleme çalıştırılmaz; yüzlerce replikte liste takılmaz.
- İşleyiş (dizme, eşleme, paket, mixdown, bölme, teslim) 2.0 ile aynıdır; 2.0 projeleri ve paketleri açılır.

## 2.0 değişiklikleri

- Ad: **Odium Audition Plugin**; arayüz odiumtr.com tasarım diliyle baştan yazıldı (rol başına 3 adım, her adımda sonuç kutusu, anlaşılır hata mesajları, hata raporu kopyalama).
- Paketle gelen FFmpeg artık gerçekten bulunuyor (CEP `file:///` yol hatası). PATH güncel değilse de bulunur.
- Kullanıcı bir WAV açmışken işlemler yanlış belgeye gitmiyor; dizme sonrası odak session'a dönüyor; kaydetme her zaman session'ı kaydediyor.
- "Orijinalleri diz"e iki kez basmak artık çift dizmiyor ve eşlemeleri silmiyor.
- Eşleme bölge tabanlı: kaydı olmayan replik sonrakileri kaydırmıyor; orijinalden biraz önce başlayan kayıt doğru repliğe gidiyor; delete-silence parçaları birleşiyor.
- Paket Audition'ın kendi session kopyasıyla yapılıyor: yalnız gerçekten kullanılan sesler, çift kopya yok, zip tek klasöre açılıyor (standart `/` yollar).
- Mixçi: tek tuşla otomatik mixdown (orijinal track susturulur, sonra geri açılır), sessiz/eksik mixdown algılama, tekrar bölme.
- Hız: 488 replikte bölme + düzey eşitleme ~32 dk → ~5 sn (Node'da WAV işleme), export dakikalar → ~5 sn (toplu ffmpeg).
- Süreler dosya başlığından anında okunuyor (bozuk dosyalar önceden raporlanıyor).
- Kaldığı yerden devam: `.odium` bulunamazsa proje session'daki orijinallerden kurulur (v1.x'ten kalan yarım işler, "Save As" ile taşınmış session'lar). Orijinalleri silip yeniden dizmek gerekmez.
- Session açılınca/değişince panel ↻'siz algılar.
- Dev paket koruması: paket yalnız session'ın kullandığı sesleri alır (v1.x session klasörünü tümüyle tarıyordu: 150 GB'lık paketlerin sebebi). Yeni: boyut tahmini, 20 GB üstü onay (en büyük dosyalar listelenir), disk alanı kontrolü, eski paket zip'lerini temizleme, offline ses uyarısı.
- Ctrl+S artık sadece kaydediyor (v1.x'te her basışta tam paket + zip üretiyordu).
- Bölme: orijinali bulunamayan replikler için "düzeyi eşitlenmedi" uyarısı (v1.x'te bölme tamamen duruyordu). v1.x paketleri ve doğrudan project.json ile bölme test edildi.
- Kurulum, Audition açıksa kapatılmasını ister.
