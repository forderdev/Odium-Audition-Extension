// Panel (client/js/auth.js) ile AYNI kural: "Odium", "ODİUM" ve "odıum" tek hesaptır.
// Panelin gönderdiği şifre anahtarı bu ada göre tuzlandığı için ikisi birlikte değişmelidir.
export function usernameKey(name) {
  return String(name == null ? "" : name)
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .replace(/\u0307/g, "");
}

export function usernameProblem(name) {
  const clean = String(name == null ? "" : name).normalize("NFKC").trim().replace(/\s+/g, " ");
  if (clean.length < 3 || clean.length > 32) return "Kullanıcı adı 3 ile 32 karakter arasında olmalı.";
  if (!/^[\p{L}\p{N} ._-]+$/u.test(clean)) return "Kullanıcı adında yalnızca harf, rakam, boşluk, nokta, alt çizgi ve tire olabilir.";
  return "";
}
