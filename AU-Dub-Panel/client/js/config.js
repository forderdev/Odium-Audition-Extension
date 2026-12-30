// Panelin dış bağlantıları.
// authUrl: hesap sunucusu. "server" klasöründeki "npm run kur" komutu burayı ve version.json'u
// kendisi doldurur. version.json'daki authUrl buradakinden önceliklidir: sunucu adresi değişirse
// yeni kurulum dosyası çıkarmadan açık paneller yeni adrese geçer.
window.OdiumConfig = {
  authUrl: "https://exmltmkvcltzvfodojuf.supabase.co/functions/v1/odium-hesap",
  updateManifestUrls: [
    "https://api.github.com/repos/forderdev/Odium-Audition-Extension/contents/AU-Dub-Panel/version.json?ref=main",
    "https://raw.githubusercontent.com/forderdev/Odium-Audition-Extension/main/AU-Dub-Panel/version.json"
  ]
};
