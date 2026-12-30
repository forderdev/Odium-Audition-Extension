// Supabase Edge Function giriş noktası (Deno).
import postgres from "npm:postgres@3.4.12";
import { createDb, PG_OPTIONS } from "./db.js";
import { serve } from "./index.js";

const env = { DB: createDb(postgres(Deno.env.get("SUPABASE_DB_URL"), PG_OPTIONS)) };
for (const name of ["PEPPER", "ADMIN_KEY", "MAIL_FROM", "RESEND_API_KEY", "BREVO_API_KEY"]) env[name] = Deno.env.get(name) || "";

// Yanıt gittikten sonra süren işler (e-posta, temizlik) yarıda kesilmesin.
const ctx = { waitUntil: (p) => { if (globalThis.EdgeRuntime) globalThis.EdgeRuntime.waitUntil(p); } };

Deno.serve((req) => serve(req, env, ctx));
