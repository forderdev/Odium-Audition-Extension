(function (global) {
  // Uygulama içi yardım. Her konu: belirti (title), sırayla yapılacaklar (steps).
  //  codes : bu konuyu açan hata kodları (host.jsx, projectStore.js, app.js, hesap sunucusu)
  //  on    : "Takıldım" listesinde gösterildiği adımlar
  //  act   : konunun altındaki hazır düğmeler (app.js > HELP_ACTIONS)
  //  words : aramada bulunması için ek sözcükler

  var TOPICS = [
    /* ---- Session ---- */
    { id: "session-yok", title: "Panel session'ımı görmüyor", codes: ["NO_SESSION"], on: ["voStep1"], act: ["refresh"],
      words: "açık multitrack yok bulunamadı proje",
      steps: ["Audition'da File > New > Multitrack Session'ı aç (Ctrl+N).",
        "Bir isim yaz, klasörünü seç ve OK de. Eski bir işe devam ediyorsan File > Open ile .sesx dosyasını aç.",
        "Panel birkaç saniye içinde session'ın adını en üstte gösterir."] },
    { id: "session-kaydet", title: "Session diske kaydedilmemiş diyor", codes: ["UNSAVED"], act: ["refresh"], words: "save as kaydet",
      steps: ["Audition'da session'a tıkla.", "File > Save As ile bir klasöre kaydet. Panel dosyalarını bu klasöre yazar.", "Panele dönüp aynı düğmeye yeniden bas."] },
    { id: "session-karisik", title: "Birden çok session açık ya da yanlış session seçili", codes: ["AMBIGUOUS_SESSION", "FOCUS_FAILED"], act: ["refresh"], words: "yanlış session iki session",
      steps: ["Audition'da çalışmak istediğin session'ın sekmesine tıkla.", "Panelin en üstündeki ad değişince devam et.", "Değişmiyorsa öteki session'ları kapat."] },
    { id: "audition-mesgul", title: "Audition yanıt vermiyor", codes: ["HOST_BUSY"], act: ["refresh"], words: "dondu takıldı bekliyor kilitlendi",
      steps: ["Audition'da açık bir uyarı ya da ayar penceresi var mı bak; varsa kapat.", "Kayıt ya da oynatma sürüyorsa durdur.", "Panelde işlemi yeniden başlat. Hâlâ yanıt yoksa session'ı kaydedip Audition'ı kapat, yeniden aç."] },
    { id: "baglanti", title: "Panel Audition'a bağlanamıyor", codes: ["EVAL_ERROR", "HOST_MISSING", "NO_CEP", "BAD_RESPONSE", "BRIDGE"], act: ["report"], words: "host.jsx komut çalıştırılamadı",
      steps: ["Çalışmanı kaydet, Audition'ı tamamen kapat ve yeniden aç.", "Düzelmezse OdiumAuditionPluginSetup.exe'yi yeniden çalıştır. Projelerin silinmez.", "Yine olmazsa hata raporunu kopyalayıp gönder."] },

    /* ---- Seslendiren 1: dizme ---- */
    { id: "bos-track", title: "Boş track bulunamadı diyor", codes: ["NO_FREE_TRACK"], words: "track ekle",
      steps: ["Audition'da Multitrack > Track > Add Mono Audio Track ile yeni bir track ekle.", "En üstteki track boş kalsın; orijinaller oraya dizilir.", "Yeniden dene."] },
    { id: "zaten-dizili", title: "Orijinaller zaten dizili ama panel okuyamıyor", codes: ["TRACK_NOT_EMPTY"], act: ["refresh"], words: "ORIGINAL_REF çift dizme",
      steps: ["Orijinalleri silme. Session'ı kaydedip Audition'ı yeniden başlat.", "Session'ı aç. Panel projeyi dizili orijinallerden kendisi kurar."] },
    { id: "klasor-bos", title: "Klasörde ses bulunamadı", codes: ["NO_AUDIO"], words: "klasör yok ses dosyası bulunamadı erişilemedi",
      steps: ["Seçtiğin klasörü Windows'ta aç ve içinde wav, mp3, ogg ya da flac dosyaları olduğundan emin ol.", "Sesler hâlâ zip'in içindeyse önce zip'i klasöre çıkar.", "Doğru klasörü 'Seç' ile yeniden göster."] },
    { id: "bozuk-ses", title: "Bazı dosyaların süresi okunamıyor", codes: ["UNREADABLE"], on: ["voStep1"], words: "bozuk desteklenmeyen biçim wem bank",
      steps: ["Listede adı geçen dosyaya Audition'da çift tıkla. Açılmıyorsa dosya bozuktur ya da oyunun kendi biçimindedir.", "Bozuk dosyayı gönderen kişiden yeniden iste ya da WAV'a çevir.", "Acelen varsa o dosyayı klasörden çıkarıp yeniden diz."] },
    { id: "dizilemedi", title: "Bazı orijinaller dizilemedi", codes: ["PARTIAL", "NONE_PLACED"], words: "dosya açılamadı",
      steps: ["Klasör bir ağ sürücüsünde ya da bulutta mı bak. Öyleyse bilgisayarına kopyala.", "Dosya adı çok uzunsa klasörü C:\\Dublaj gibi kısa bir yola taşı.", "Session'daki 1. track'i boşaltıp yeniden diz."] },
    { id: "sira", title: "Replikler istediğim sırada dizilmedi", on: ["voStep1"], words: "sıralama isim numara",
      steps: ["Sesler dosya adına göre sıralanır: 2, 10'dan önce gelir.", "Farklı bir sıra istiyorsan adların başına 001, 002 gibi numara koy.", "Dosya adları teslimde aynen korunur; bunu dublaj sorumlusuna sormadan değiştirme."] },

    /* ---- Seslendiren 2: kayıt + eşleme ---- */
    { id: "kayit-nasil", title: "Kaydı nasıl ve nereye alacağım?", codes: ["NO_RECORDINGS", "NO_TRACK"], on: ["voStep2"], words: "kayıt mikrofon track 2 record arm shift boşluk",
      steps: ["2. track'in başındaki R düğmesine bas; kırmızı yansın.", "İmleci, seslendireceğin orijinalin başladığı yere koy.", "Shift+Boşluk ile kaydı başlat, bitince yine Shift+Boşluk ile durdur.", "Orijinalden uzun sürmesi sorun değil. Kayıt kırpılmaz."] },
    { id: "ses-gelmiyor", title: "Mikrofonum kayda girmiyor", on: ["voStep2"], words: "mikrofon ses yok giriş input donanım",
      steps: ["Edit > Preferences > Audio Hardware'i aç. Default Input'ta kendi mikrofonun seçili olsun.", "2. track'in giriş (Input) menüsünden mikrofonunu seç.", "R yanarken konuş. Seviye çubuğu oynuyorsa hazırsın."] },
    { id: "eslesmedi", title: "Bir kayıt yanlış repliğe bağlandı ya da boş kaldı", codes: ["UNMATCHED"], on: ["voStep2"], act: ["lines"], words: "eşleme yanlış kaydı yok düzelt",
      steps: ["Replik listesini aç ve sorunlu repliğe tıkla.", "Doğru kaydı seç. Seçim hemen kaydedilir.", "Çoğu kaymışsa kayıtları orijinallerin tam altına taşıyıp yeniden eşle."] },

    /* ---- Seslendiren 3: paket ---- */
    { id: "disk", title: "Diskte yer kalmadı", codes: ["NO_SPACE", "ENOSPC"], on: ["voStep3"], words: "disk dolu alan",
      steps: ["Paket için, session'daki seslerin iki katı kadar boş alan gerekir.", "Eski paket zip'lerini ve Geri Dönüşüm Kutusu'nu temizle.", "Yer yoksa session klasörünü başka bir diske taşı ve oradan aç."] },
    { id: "buyuk-paket", title: "Paket çok büyük oldu", on: ["voStep3"], words: "gb boyut büyük",
      steps: ["Pakete yalnızca session'da kullanılan sesler girer. Panel en büyüklerini listeler.", "Listede işle ilgisi olmayan uzun bir dosya varsa onu session'dan sil, kaydet ve yeniden paketle.", "Boyut normalse onaylayıp devam et."] },
    { id: "kaydedilemedi", title: "Session kaydedilemedi", codes: ["SAVE_FAILED"], words: "ctrl s kaydet",
      steps: ["Audition'da session'a tıklayıp Ctrl+S'ye bas ve çıkan uyarıyı oku.", "Dosya salt okunursa ya da bulut klasöründeyse File > Save As ile başka yere kaydet.", "Kaydolunca panelde yeniden dene."] },
    { id: "paket-olmadi", title: "Paket hazırlanamadı", codes: ["EXPORT_FAILED", "PACKAGE_FAILED"], act: ["report"], words: "zip oluşturulamadı kopyalanamadı",
      steps: ["Session'ı kaydet, oynatmayı durdur ve yeniden dene.", "Audition'da kırmızı ya da 'offline' görünen clip varsa düzelt (File > Link Media).", "Session klasörünün yolu çok uzunsa C:\\Dublaj gibi kısa bir yere taşı."] },
    { id: "offline-ses", title: "Session'da eksik (offline) ses var", on: ["voStep3"], words: "offline missing eksik media",
      steps: ["Files panelinde soru işaretli dosyaya sağ tıkla, Link Media de.", "Dosyanın yeni yerini göster.", "Session'ı kaydedip paketi yeniden hazırla."] },

    /* ---- Mixçi 1: paket açma ---- */
    { id: "zip-acilmiyor", title: "Zip açılmıyor", codes: ["ZIP_FAILED"], on: ["mxStep1"], words: "bozuk zip indirme yarım",
      steps: ["Zip'in tamamen indiğinden emin ol. Boyutu, gönderenin dosyasıyla aynı olmalı.", "Diskte en az zip'in iki katı yer olsun.", "Zip'i C:\\Dublaj gibi kısa bir klasöre taşıyıp yeniden aç. Olmazsa yeniden indir."] },
    { id: "yanlis-zip", title: "Bu pakette Odium projesi yok diyor", codes: ["NO_PROJECT"], on: ["mxStep1"], words: "proje dosyası yok yanlış zip",
      steps: ["Seslendirenden, paneldeki 'Paketi hazırla' düğmesiyle oluşan zip'i iste. Elle ziplenmiş klasör çalışmaz.", "Elinde yalnızca ses dosyaları varsa alttaki 'Zip yok, sesler ayrı geldi' yolunu kullan."] },
    { id: "eslenmemis-paket", title: "Pakette eşlenmiş kayıt yok", codes: ["NO_BOUNDS"], words: "eşlenmemiş seslendiren",
      steps: ["Seslendirene yaz: panelde 'Kayıtları eşle' adımını yapıp paketi yeniden göndersin.", "Beklemek istemiyorsan session'ı aç, 'Zip yok, sesler ayrı geldi' ile kendin eşle."] },
    { id: "session-acilmadi", title: "Session Audition'da açılmadı", codes: ["OPEN_FAILED", "NOT_FOUND"], words: "sesx açılamadı",
      steps: ["Paketin açıldığı klasördeki .sesx dosyasına çift tıkla.", "Audition 'daha yeni bir sürümle kaydedilmiş' derse Audition'ı güncelle.", "Session açılınca panel projeyi kendisi yükler; Aç adımını tekrarlaman gerekmez."] },
    { id: "paketsiz", title: "Zip yok, elimde ayrı ses dosyaları var", codes: ["HAS_PROJECT", "SAME_TRACK"], on: ["mxStep1"], words: "paketsiz ayrı sesler",
      steps: ["Audition'da boş bir session aç ve kaydet.", "1. track'e orijinalleri, tam altlarına 2. track'e kayıtları koy.", "Panelde 'Zip yok, sesler ayrı geldi' bölümünü açıp 'Session'dan oku ve eşle'ye bas.", "Session'ın zaten bir projesi varsa bu yola gerek yok; doğrudan Böl adımına geç."] },

    /* ---- Mixçi 2: mixdown + bölme ---- */
    { id: "mixdown-ses-yok", title: "Mixdown sessiz ya da ses yok diyor", codes: ["NOTHING_TO_MIX", "ALL_SILENT"], on: ["mxStep2"], words: "mute sessiz susturulmuş",
      steps: ["Kayıt track'inin M (mute) düğmesi kapalı olsun.", "Hiçbir track'te S (solo) açık kalmasın.", "Kayıt track'i kısık ya da başka bir çıkışa yönlenmiş olmasın.", "Orijinal track'i panel kendisi susturur, sonra geri açar."] },
    { id: "mixdown-baslamiyor", title: "Mixdown başlamıyor ya da bitmiyor", codes: ["MIXDOWN_DISABLED", "MIXDOWN_TIMEOUT", "NO_MIXDOWN", "NO_MIXDOWN_DOC", "WRITE_FAILED"], on: ["mxStep2"], words: "mixdown uzun sürüyor",
      steps: ["Oynatmayı durdur, session'ın içine bir kez tıkla ve yeniden dene.", "Uzun ve çok efektli session'larda birkaç dakika sürmesi normaldir.", "Olmuyorsa File > Export > Multitrack Mixdown > Entire Session ile kendin al, sonra 'Kendi mixdown dosyamı seçeceğim' de."] },
    { id: "mix-kisa", title: "Mixdown kısa diyor", codes: ["MIX_TOO_SHORT"], words: "başından sonuna entire session",
      steps: ["Mixdown'ı session'ın en başından (0:00) sonuna kadar al: File > Export > Multitrack Mixdown > Entire Session.", "Time Selection seçeneğini kullanma; parçaların yeri kayar.", "Yeni dosyayı seçip yeniden böl."] },
    { id: "duzey", title: "Parçaların ses düzeyi değişti", on: ["mxStep2"], words: "düzey seviye loudness volume eşitle",
      steps: ["'Orijinal ses düzeyine eşitle' açıkken her parça, orijinalinin ortalama düzeyine çekilir.", "Kendi verdiğin düzey aynen kalsın istiyorsan bu seçeneği kapatıp yeniden böl."] },

    /* ---- Mixçi 3: export ---- */
    { id: "ffmpeg", title: "FFmpeg bulunamadı", codes: ["FFMPEG_MISSING"], on: ["mxStep3"], act: ["ffmpeg"], words: "ffmpeg yok",
      steps: ["OdiumAuditionPluginSetup.exe'yi yeniden çalıştır; FFmpeg'i kendisi indirir.", "İnternetin kısıtlıysa ffmpeg.exe'yi indirip eklentinin tools klasörüne koy.", "Sonra aşağıdaki düğmeyle yeniden arat."] },
    { id: "export-eksik", title: "Bazı dosyalar teslim klasöründe yok", codes: ["NOTHING_EXPORTED"], on: ["mxStep3"], act: ["lines"], words: "eksik export kaydı yok",
      steps: ["Kaydı olmayan replik teslim edilmez; yanlışlıkla orijinal ses teslim edilmesin diye boş bırakılır.", "Replik listesinde 'kayıt yok' yazanları seslendirenden iste.", "Mix değiştiyse önce Böl adımını tekrarla, sonra yeniden teslim et."] },
    { id: "format", title: "Hangi formatı seçmeliyim?", on: ["mxStep3"], words: "preset wav 48k 24 mono format",
      steps: ["Oyun stüdyosu özellikle bir format istediyse onu seç.", "Emin değilsen 'WAV 48kHz 24-bit Mono' kalsın; oyun dublajında en güvenli seçenek.", "Yanlış seçtiysen formatı değiştirip dosyaları yeniden yaz; aynı adlı eskilerin üzerine yazılır."] },

    /* ---- Genel ---- */
    { id: "pencere-gorunmuyor", title: "Dosya seçme penceresi açılmadı", on: ["mxStep1", "voStep1"], words: "pencere arkada görünmüyor seç",
      steps: ["Pencerenin gelmesi birkaç saniye sürebilir.", "Alt+Tab ile bak; başka bir pencerenin arkasında kalmış olabilir.", "Klasör yolunu kutuya kendin de yapıştırabilirsin."] },
    { id: "yazma-izni", title: "Klasöre yazılamıyor", codes: ["EPERM", "EACCES", "EROFS", "EBUSY"], words: "izin erişim engellendi salt okunur",
      steps: ["Session'ı zip'in içinden değil, çıkarılmış bir klasörden aç.", "Klasör OneDrive, Drive ya da Program Files içindeyse C:\\Dublaj gibi bir yere taşı.", "Antivirüs 'denetimli klasör erişimi' uyarısı veriyorsa Audition'a izin ver."] },
    { id: "proje-bozuk", title: "Proje dosyası okunamadı", codes: ["PROJECT_CORRUPT"], act: ["report"], words: "project.json bozuk",
      steps: ["Session klasöründeki gizli .odium klasörünün adını .odium-eski yap. Silme.", "Session'ı kapatıp yeniden aç. Panel projeyi dizili orijinallerden kurar.", "Kayıtları yeniden eşle."] },
    { id: "guncelleme", title: "Güncelleme inmiyor ya da kurulmuyor", words: "update güncelle sürüm setup",
      steps: ["Güncelle'ye bastıktan sonra kurulum penceresi açılır. Çalışmanı kaydet, Audition'ı kapat, kurulumu bitir.", "Windows 'bilgisayarınızı korudu' derse Ek bilgi > Yine de çalıştır'a bas.", "Kurulum bitince Audition'ı yeniden aç. Projelerin ve hesabın aynen durur."] },
    { id: "destek", title: "Hiçbiri işe yaramadı", act: ["report", "tools"], words: "destek yardım hata raporu",
      steps: ["Hata raporunu kopyala.", "Ekip kanalına yapıştırıp ne yaparken olduğunu bir cümleyle yaz.", "Rapor dosya adları ve klasör yolları içerir; şifren içinde olmaz."] },

    /* ---- Hesap ---- */
    { id: "ilk-giris", title: "Eski kullanıcı adım ve şifrem vardı, ne yapacağım?", codes: ["LEGACY_EXPIRED"], on: ["gate"], words: "eski hesap 2.0 geçiş",
      steps: ["Eski kullanıcı adın ve şifrenle bir kez giriş yap.", "Panel senden kendi kullanıcı adını ve şifreni belirlemeni ister. Bundan sonra yalnızca onlar çalışır.", "Eski şifreni hatırlamıyorsan ya da süre dolduysa aynı kullanıcı adıyla, davet koduyla yeniden kayıt ol."] },
    { id: "sifremi-unuttum", title: "Kullanıcı adımı ya da şifremi unuttum", codes: ["BAD_LOGIN", "BAD_RECOVERY", "BAD_CODE", "BAD_PASSWORD"], on: ["gate"], words: "şifre parola kullanıcı adı sıfırla kurtarma kodu e-posta mail",
      steps: ["Giriş ekranında 'Giriş bilgimi unuttum'a bas.", "Hesabına e-posta eklediysen adresini yaz: kullanıcı adın ve sıfırlama kodun gelir. İstediğin kadar isteyebilirsin.", "E-posta eklemediysen kullanıcı adını ve kayıtta verilen kurtarma kodunu yaz.", "Hiçbiri yoksa stüdyo yöneticisine yaz: hesabını geçici bir şifreyle yeniden oluşturur, ilk girişte kendi bilgilerini belirlersin."] },
    { id: "davet", title: "Davet kodu nedir, nereden bulurum?", codes: ["BAD_INVITE", "REGISTRATION_CLOSED"], on: ["gate"], words: "davet kodu kayıt ol",
      steps: ["Davet kodu, panele yalnızca ekibin kayıt olması içindir. ODIUM- ile başlar.", "Stüdyo yöneticisinden iste.", "Büyük küçük harf ve tire fark etmez. Kod yalnızca kayıtta sorulur."] },
    { id: "hesap-sunucu", title: "Hesap sunucusuna ulaşılamıyor", codes: ["OFFLINE", "NO_SERVER", "NOT_READY", "SERVER_ERROR", "MAIL_OFF"], words: "internet bağlantı sunucu",
      steps: ["İnternet bağlantını kontrol et ve yeniden dene.", "VPN ya da kurumsal güvenlik duvarı kullanıyorsan kapatıp dene.", "Daha önce giriş yaptıysan internetsiz 30 gün çalışabilirsin."] },
    { id: "hesap-kilit", title: "Çok fazla deneme yaptın diyor", codes: ["TOO_MANY", "ACCOUNT_DISABLED"], words: "kilitlendi kapatılmış",
      steps: ["Yazan süre kadar bekle; bu sırada deneme yapma.", "Beklemeden girmek için 'Giriş bilgimi unuttum'la yeni şifre belirle.", "Hesabın kapatılmış yazıyorsa stüdyo yöneticisine yaz."] }
  ];

  var byCode = {}, byId = {};
  TOPICS.forEach(function (t) {
    byId[t.id] = t;
    (t.codes || []).forEach(function (c) { byCode[c] = t; });
  });

  // Kodu olmayan hatalar (dosya sistemi, ffmpeg) mesajından tanınır.
  var PATTERNS = [
    [/ENOSPC|yer yok/i, "disk"],
    [/Klasör bulunamadı|ses dosyası bulunamadı|seslere erişilemedi/i, "klasor-bos"],
    [/EPERM|EACCES|EROFS|EBUSY|yazılamıyor/i, "yazma-izni"],
    [/Zip açılamadı/i, "zip-acilmiyor"],
    [/Zip oluşturulamadı|session kopyası/i, "paket-olmadi"],
    [/FFmpeg/i, "ffmpeg"],
    [/Mixdown/i, "mixdown-baslamiyor"]
  ];

  function forError(e) {
    var code = e && e.code;
    if (code && byCode[code]) return byCode[code];
    var text = String((e && e.message) || "");
    for (var i = 0; i < PATTERNS.length; i++) if (PATTERNS[i][0].test(text)) return byId[PATTERNS[i][1]];
    return null;
  }

  function fold(s) {
    return String(s).replace(/[İIı]/g, "i").toLowerCase().replace(/ş/g, "s").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ö/g, "o").replace(/ç/g, "c").replace(/i\u0307/g, "i");
  }

  // Yazılan her sözcüğü içeren konular; başlıkta geçenler önce.
  function search(query) {
    var words = fold(query).split(/[^a-z0-9.]+/).filter(Boolean);
    if (!words.length) return [];
    return TOPICS.map(function (t) {
      var title = fold(t.title), all = title + " " + fold((t.words || "") + " " + t.steps.join(" "));
      var score = 0;
      for (var i = 0; i < words.length; i++) {
        if (all.indexOf(words[i]) < 0) return { score: 0 };
        score += title.indexOf(words[i]) >= 0 ? 3 : 1;
      }
      return { topic: t, score: score };
    }).filter(function (r) { return r.score > 0; }).sort(function (a, b) { return b.score - a.score; }).map(function (r) { return r.topic; });
  }

  global.OdiumHelp = {
    topics: TOPICS,
    get: function (id) { return byId[id] || null; },
    forStep: function (step) { return TOPICS.filter(function (t) { return t.on && t.on.indexOf(step) >= 0; }); },
    forError: forError,
    search: search
  };
})(window);
