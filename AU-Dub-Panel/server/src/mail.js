// Şifre sıfırlama e-postası. İki sağlayıcıdan hangisinin anahtarı varsa o kullanılır.
//  Resend: alan adı doğrulaması ister (ör. odiumtr.com).
//  Brevo : alan adı gerekmez, tek bir gönderen adresi doğrulamak yeterlidir.

export function mailEnabled(env) {
  return !!(env.MAIL_FROM && (env.RESEND_API_KEY || env.BREVO_API_KEY));
}

export async function sendMail(env, to, subject, text) {
  let res;
  if (env.RESEND_API_KEY) {
    res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "Odium Stüdyo <" + env.MAIL_FROM + ">", to: [to], subject, text })
    });
  } else {
    res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ sender: { name: "Odium Stüdyo", email: env.MAIL_FROM }, to: [{ email: to }], subject, textContent: text })
    });
  }
  if (!res.ok) throw new Error("E-posta gönderilemedi: HTTP " + res.status + " " + (await res.text()).slice(0, 300));
}
