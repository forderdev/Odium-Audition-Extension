# Odium Audition Plugin 2.0

Adobe Audition için oyun dublajı paneli (Odium Stüdyo). İki rol, her biri üç adım:

| Seslendiren | Mixçi |
|---|---|
| 1. **Orijinalleri diz** — klasördeki sesler isme göre sıralanıp session'ın 1. track'ine (`ORIGINAL_REF`) aralıklı dizilir. | 1. **Paketi aç** — seslendirmenden gelen `.zip` seçilir; panel açar ve session'ı Audition'da açar. |
| 2. **Kaydını al, sonra eşle** — her orijinalin altına 2. track'e kayıt alınır; panel her kaydı üstündeki orijinale bağlar. | 2. **Mixdown al ve böl** — panel orijinal track'i susturup session'ın tamamını mixdown eder, her repliği kendi kaydının aralığından keser, ses düzeyini orijinaline eşitler. |
| 3. **Mixçiye gönder** — session kaydedilir, Audition tüm sesleriyle kopyalar, tek bir zip hazırlanır. | 3. **Export et** — seçilen formatta, dosyalar **orijinal isimleriyle** çıkar. |

Temel kural: kayıt orijinalden uzun olabilir (3 sn'lik replik için 20 sn kayıt). Kayıt **asla** orijinal süreye kırpılmaz; kesim, kaydın timeline'daki gerçek aralığıdır.

## Kurulum (kullanıcı)

1. `OdiumAuditionPluginSetup.exe`'yi çalıştır (yönetici izni gerekmez).
2. Audition'ı tamamen kapatıp aç.
3. `Window > Extensions > Odium Audition Plugin`.

Kurulum; eski "AU Dub Panel" sürümünü kaldırır (içindeki FFmpeg'i taşır), CEP debug modunu açar ve FFmpeg yoksa indirir. Eski sürümden gelenlerde Audition'da bir kez *"Unable to load 'AU Dub Panel'"* yazan boş pencere çıkabilir; kapatmak yeterli.

Panel yeni sürümü kendisi bulur: üst çubukta **Güncelle** çıkar, basınca kurulum iner ve açılır.

## Kullanım ipuçları

- Panel, açık **multitrack session**'la çalışır ve hangi session'ı hedeflediğini üstte gösterir. Audition'da session açınca ya da başkasına geçince panel birkaç saniyede kendisi algılar. Bir clip'e çift tıklayıp dalga formunu açmış olsan da işlemler doğru session'a yapılır.
- **Kaldığın yerden devam:** proje verisi session klasöründe `.odium/project.json`'dadır; session açılınca kendisi yüklenir. Proje dosyası yoksa (session başka yere kaydedilmiş, eski sürümden kalma) panel projeyi session'daki `ORIGINAL_REF` clip'lerinden kurar; orijinalleri silip yeniden dizmek **gerekmez**.
- Panel odaktayken **Ctrl+S** session'ı ve projeyi kaydeder (paket yapmaz). Paket yalnız "Paketi hazırla" ile yapılır; 20 GB'tan büyükse en büyük dosyaları gösterip onay ister, disk alanı yetmezse başlamaz, aynı session'ın önceki paket zip'ini siler.
- Mixçi "Paketim yok, sesler ayrı geldi" ile paketsiz de çalışabilir: 1. track orijinaller (isimleriyle), 2. track kayıtlar.
- Mix değişirse "Mixdown al ve böl"e tekrar basmak yeterli; eski mixdown dosyaları temizlenir.
- Kaydı olmayan repliğe export'ta **orijinal ses konmaz**; listede "kaydı yok" diye raporlanır.
- Sorun olursa en alttaki **Hata raporunu kopyala** → rapor panoya gelir, destek için yapıştır.
- Gelişmiş araçlar ve log: panelde `↑ ↑ ↓ ↓ ← → ← → B A`.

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
client/js/app.js         Rol akışları, adım kartları, güncelleme
client/js/projectStore.js  Proje modeli ve Node tarafı motor: WAV başlığından süre,
                         Node'da WAV bölme + düzey eşitleme, toplu ffmpeg export,
                         paketleme, paket açma
client/js/auditionBridge.js  Promise tabanlı host çağrıları
client/js/auth*, authGate.js  Giriş (dokunma: bölünmüş hesap parçaları)
installer/               Inno Setup betiği + ikon
tests/                   node --test birim testleri
```

Testler (FFmpeg PATH'te ya da eklenti klasöründeyse gerçek ses işlenir):

```bash
node --test tests/*.test.js
```

Geliştirme kopyasını Audition'a kurmak: `INSTALL.bat` (CEP debug portu için kök klasördeki `.debug`'ı da kopyala: `http://localhost:8088`).

Audition 26'da doğrulanan davranışlar (host.jsx başında da yazıyor): `app.activeDocument = x` yok sayılır, odak için `doc.activate()`; `app.openDocument` WAV'ı öne alır; clip zamanları sample cinsindendir; `Multitrack.MixdownAllToNewFile` diyalogsuz mixdown üretir; `doc.exportDocument(path, {copyReferencedDocuments:true})` session'ı tüm medyasıyla göreli yollarla kopyalar.

### Yeni sürüm yayınlama

1. Sürümü artır: `client/js/projectStore.js` (`APP_VERSION`), `CSXS/manifest.xml`, `installer/OdiumAuditionPlugin.iss`, `version.json`, `installer/version.json`.
2. Derle: `"C:\Program Files\Inno Setup 7\ISCC.exe" installer\OdiumAuditionPlugin.iss` → `dist/OdiumAuditionPluginSetup.exe`.
3. GitHub'da yeni Release (tag `vX.Y`), asset: `OdiumAuditionPluginSetup.exe` (isim birebir).
4. Release'ten SONRA repodaki `AU-Dub-Panel/version.json`'u güncelleyip push et. Açık paneller bunu okuyup güncelleme önerir.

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
